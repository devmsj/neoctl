import type { JsonSchema, Tool } from "../tool.js";

export type PlanItemStatus = "pending" | "in_progress" | "completed";

export interface PlanItem {
  description: string;
  status: PlanItemStatus;
  subitems?: PlanItem[];
}

export interface PlanToolInput {
  items: PlanItem[];
  title?: string;
  note?: string;
}

/** The caller already holds the plan it sent; only the resulting progress is new. */
export interface PlanToolOutput {
  progress: string;
}

const PLAN_ITEM_STATUSES: PlanItemStatus[] = ["pending", "in_progress", "completed"];

function planItemSchema(depth = 3): JsonSchema {
  const schema: JsonSchema = {
    type: "object",
    properties: {
      description: { type: "string" },
      status: { type: "string", enum: PLAN_ITEM_STATUSES },
    },
    required: ["description", "status"],
    additionalProperties: false,
  };
  if (depth > 0) {
    schema.properties = {
      ...schema.properties,
      subitems: {
        type: "array",
        description: "Optional ordered sub-steps.",
        items: planItemSchema(depth - 1),
      },
    };
  }
  return schema;
}

export const planTool: Tool<PlanToolInput> = {
  name: "plan_update",
  description: "Create or update the visible task plan. Send the full current plan each time and mark items completed as they finish; split a main item into subitems when that keeps progress verifiable. Returns the resulting progress.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Optional short title." },
      note: { type: "string", description: "Optional short note about this update." },
      items: {
        type: "array",
        description: "Ordered plan items, each optionally with subitems.",
        items: planItemSchema(),
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
  metadata: { readOnly: true, concurrent: true, visible: true, maxResultSizeChars: 8192, searchHint: "update visible plan" },
  validate(input: unknown): PlanToolInput {
    const record = input as PlanToolInput;
    return {
      title: record.title,
      note: record.note,
      items: record.items,
    };
  },
  validateInput(input) {
    if (!input.items.length) return { ok: false, message: "plan.items must contain at least one item" };
    const validationError = validatePlanItems(input.items, "plan.items");
    if (validationError) return { ok: false, message: validationError };
    return { ok: true, value: input };
  },
  isConcurrencySafe() {
    return true;
  },
  async call(input) {
    const counts = countPlanItems(input.items);
    const output: PlanToolOutput = { progress: `${counts.completed}/${counts.total}` };
    return { ok: true, output, summary: `${counts.completed}/${counts.total} completed` };
  },
};

interface PlanCounts {
  total: number;
  completed: number;
  inProgress: number;
  pending: number;
}

function countPlanItems(items: readonly PlanItem[]): PlanCounts {
  const counts: PlanCounts = { total: 0, completed: 0, inProgress: 0, pending: 0 };
  for (const item of items) {
    counts.total += 1;
    if (item.status === "completed") counts.completed += 1;
    else if (item.status === "in_progress") counts.inProgress += 1;
    else counts.pending += 1;
    if (item.subitems?.length) {
      const subitemCounts = countPlanItems(item.subitems);
      counts.total += subitemCounts.total;
      counts.completed += subitemCounts.completed;
      counts.inProgress += subitemCounts.inProgress;
      counts.pending += subitemCounts.pending;
    }
  }
  return counts;
}

function validatePlanItems(items: readonly PlanItem[] | undefined, path: string): string | undefined {
  if (!Array.isArray(items)) return `${path} must be an array`;
  for (const [index, item] of items.entries()) {
    const itemPath = `${path}[${index}]`;
    if (!item.description.trim()) return `${itemPath}.description cannot be empty`;
    if (!PLAN_ITEM_STATUSES.includes(item.status)) return `${itemPath}.status must be one of pending, in_progress, completed`;
    if (item.subitems !== undefined) {
      if (!Array.isArray(item.subitems)) return `${itemPath}.subitems must be an array`;
      if (item.subitems.length === 0) return `${itemPath}.subitems must contain at least one item when provided`;
      const subitemError = validatePlanItems(item.subitems, `${itemPath}.subitems`);
      if (subitemError) return subitemError;
    }
  }
  return undefined;
}
