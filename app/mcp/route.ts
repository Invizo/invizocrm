import { answerApp } from "@/lib/apps/http";

/** The address AI apps connect to. Reading the list of functions and calling one are both a POST. */
export const dynamic = "force-dynamic";
export const POST = answerApp;
export const GET = answerApp;
export const DELETE = answerApp;
