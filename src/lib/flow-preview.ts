export type FlowPreview = {
  steps: {
    action: string;
    target: string;
    status?: string;
    httpStatus?: number;
  }[];
  failure?: { number: number; httpStatus?: number };
};
