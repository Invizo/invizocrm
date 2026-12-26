import { NextResponse } from "next/server";
import { FlowStoreError } from "./store";

export async function flowResponse<T>(work: () => Promise<T>, status = 200) {
  try {
    return NextResponse.json((await work()) ?? { ok: true }, { status });
  } catch (error) {
    if (!(error instanceof FlowStoreError)) throw error;
    return NextResponse.json(
      { error: error.message, stepId: error.problem?.stepId ?? null },
      { status: error.code === "not_found" ? 404 : error.code === "too_many" ? 409 : 400 },
    );
  }
}
