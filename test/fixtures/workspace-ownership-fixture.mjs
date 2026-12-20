import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";

// Configure only the disposable server with this user ID. The operator has
// a separate personal workspace and no membership in the test team.
export const operatorId = randomUUID();

export async function ownershipFixture(prisma) {
  async function person(name, id) {
    const email = name + "@ownership.test";
    const password = "disposable-" + name + "-password";
    const user = await prisma.user.create({ data: {
      id, email, name, workspace: name, password: await bcrypt.hash(password, 4),
    } });
    return { id: user.id, email, password };
  }
  const owner = await person("owner");
  const admin = await person("recipient");
  const operator = await person("operator", operatorId);
  const team = await prisma.workspace.create({ data: {
    name: "Orchard QA", slug: "orchard-qa", ownerId: owner.id,
    members: { create: [
      { userId: owner.id, role: "owner" },
      { userId: admin.id, role: "admin", permissionOverrides: '{"flows:delete":false}' },
    ] },
  } });
  const other = await prisma.workspace.create({ data: {
    name: "Operations", slug: "ops-personal", ownerId: operator.id,
    members: { create: { userId: operator.id, role: "owner" } },
  } });
  return { owner, admin, operator, team, other };
}
