import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export type ArtifactStorageProvider = "local" | "s3";

export type StoredArtifact = {
  provider: ArtifactStorageProvider;
  key: string;
  reference: string;
  byteSize: number;
  checksum: string;
};

type StoreOptions = {
  namespace: string;
  localRoot: string;
  localReference: "absolute" | "relative";
};

let s3Client: S3Client | null = null;

function provider(): ArtifactStorageProvider {
  return process.env.ARTIFACT_STORAGE_PROVIDER?.toLowerCase() === "s3" ? "s3" : "local";
}

function getS3Config() {
  const bucket = process.env.S3_BUCKET?.trim();
  if (!bucket) throw new Error("S3_BUCKET is required when ARTIFACT_STORAGE_PROVIDER=s3");
  return {
    bucket,
    prefix: (process.env.S3_PREFIX || "testimprint").replace(/^\/+|\/+$/g, ""),
  };
}

function isR2Endpoint(): boolean {
  if (!process.env.S3_ENDPOINT) return false;
  const endpoint = new URL(process.env.S3_ENDPOINT);
  return endpoint.protocol === "https:" && endpoint.hostname.endsWith(".r2.cloudflarestorage.com");
}

function getS3Client(): S3Client {
  if (!s3Client) {
    const r2 = isR2Endpoint();
    s3Client = new S3Client({
      region: process.env.S3_REGION || (r2 ? "auto" : "us-east-1"),
      // Avoid the SDK's automatic full-object CRC32 on R2. Keep the
      // application's SHA-256 in object metadata for verified API reads.
      ...(r2 ? { requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" } : {}),
      ...(process.env.S3_ENDPOINT
        ? {
            endpoint: process.env.S3_ENDPOINT,
            forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
          }
        : {}),
    });
  }
  return s3Client;
}

function normalizeKey(key: string): string {
  const normalized = key.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.split("/").some((segment) => segment === ".." || segment === "")) {
    throw new Error("Artifact key is invalid");
  }
  return normalized;
}

function resolveLocal(rootPath: string, reference: string): string {
  const root = resolve(rootPath);
  const target = isAbsolute(reference) ? resolve(reference) : resolve(root, reference);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Artifact path is outside the configured storage directory");
  }
  return target;
}

function parseS3Reference(reference: string): { bucket: string; key: string } | null {
  if (!reference.startsWith("s3://")) return null;
  const withoutScheme = reference.slice(5);
  const slash = withoutScheme.indexOf("/");
  if (slash <= 0) throw new Error("Invalid S3 artifact reference");
  return { bucket: withoutScheme.slice(0, slash), key: withoutScheme.slice(slash + 1) };
}

export function createArtifactStore(options: StoreOptions) {
  const root = resolve(options.localRoot);

  return {
    async put(keyInput: string, body: Buffer, contentType: string): Promise<StoredArtifact> {
      const key = normalizeKey(keyInput);
      const checksum = createHash("sha256").update(body).digest("hex");
      if (provider() === "s3") {
        const config = getS3Config();
        const objectKey = [config.prefix, options.namespace, key].filter(Boolean).join("/");
        await getS3Client().send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: objectKey,
            Body: body,
            ContentType: contentType,
            ...(isR2Endpoint()
              ? { ContentMD5: createHash("md5").update(body).digest("base64"), Metadata: { "testimprint-sha256": checksum } }
              : { ChecksumSHA256: Buffer.from(checksum, "hex").toString("base64") }),
          }),
        );
        return {
          provider: "s3",
          key: objectKey,
          reference: `s3://${config.bucket}/${objectKey}`,
          byteSize: body.byteLength,
          checksum,
        };
      }

      const fullPath = resolveLocal(root, key);
      await mkdir(resolve(fullPath, ".."), { recursive: true });
      await writeFile(fullPath, body);
      return {
        provider: "local",
        key,
        // Keep relative references platform-neutral. Node resolves forward
        // slashes on Windows, while backslashes are ordinary filename
        // characters inside Linux containers.
        reference: options.localReference === "absolute" ? fullPath : key,
        byteSize: body.byteLength,
        checksum,
      };
    },

    async get(reference: string): Promise<Buffer> {
      const s3 = parseS3Reference(reference);
      if (s3) {
        const response = await getS3Client().send(
          new GetObjectCommand({ Bucket: s3.bucket, Key: s3.key }),
        );
        if (!response.Body) throw new Error("Artifact object has no body");
        const bytes = Buffer.from(await response.Body.transformToByteArray());
        const expected = response.Metadata?.["testimprint-sha256"];
        if (isR2Endpoint() && expected && createHash("sha256").update(bytes).digest("hex") !== expected) {
          throw new Error("Artifact checksum mismatch");
        }
        return bytes;
      }
      return readFile(resolveLocal(root, reference));
    },

    async delete(reference: string): Promise<void> {
      const s3 = parseS3Reference(reference);
      if (s3) {
        await getS3Client().send(new DeleteObjectCommand({ Bucket: s3.bucket, Key: s3.key }));
        return;
      }
      await unlink(resolveLocal(root, reference)).catch(() => undefined);
    },

    async signedDownloadUrl(reference: string, expiresInSeconds = 300): Promise<string | null> {
      const s3 = parseS3Reference(reference);
      if (!s3) return null;
      return getSignedUrl(
        getS3Client(),
        new GetObjectCommand({ Bucket: s3.bucket, Key: s3.key }),
        { expiresIn: Math.min(Math.max(expiresInSeconds, 30), 3600) },
      );
    },
  };
}

export function configuredArtifactProvider(): ArtifactStorageProvider {
  return provider();
}
