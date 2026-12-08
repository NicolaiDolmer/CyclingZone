// Local draft RPC. No argument identifies the current manager: Postgres derives
// the caller and applies the cohort, ownership and public-projection checks.
import { supabase } from "./supabase.ts";

export interface PrivateIdea {
  id: string; title: string; explanation: string; category: string; status: string;
  public_name: boolean; handle: string | null;
  version: number; reason: string | null; item_id: string | null;
  issue: number | null; date: string | null;
}
export interface PublicIdea {
  item_id: string; explanation: string; submitted_at: string; category: string; handle: string | null;
}
export interface PlayerState {
  eligible: boolean; handle: string; mine: PrivateIdea[]; follows: string[];
}

type PlayerAction = "gate" | "mine" | "follows" | "submit" | "follow" | "unfollow" | "approve_revision";
type Payload = Record<string, string | number | boolean>;
type IdeasRpc = (name: "player_ideas", args: { action: PlayerAction; payload: Payload }) =>
  PromiseLike<{ data: unknown; error: unknown }>;

async function call<T>(action: PlayerAction, payload: Payload = {}): Promise<T> {
  const { data, error } = await (supabase.rpc as unknown as IdeasRpc)("player_ideas", { action, payload });
  if (error) throw error;
  return data as T;
}

export async function loadPublicIdeas(): Promise<PublicIdea[]> {
  // The public reader has no arguments and no access to private operations.
  type PublicRpc = (name: "player_ideas_public") =>
    PromiseLike<{ data: PublicIdea[] | null; error: unknown }>;
  const { data, error } = await (supabase.rpc as unknown as PublicRpc)("player_ideas_public");
  if (error) throw error;
  return data ?? [];
}

export async function loadPlayerIdeas(): Promise<PlayerState> {
  const gate = await call<{ eligible: boolean; handle?: string | null }>("gate");
  const [mine, follows] = await Promise.all([call<PrivateIdea[]>("mine"), call<string[]>("follows")]);
  return { eligible: gate.eligible, handle: gate.handle ?? "", mine, follows };
}

export function findSubmittedIdea(requestId: string) {
  return call<PrivateIdea[]>("mine", { request_id: requestId }).then(rows => rows[0] ?? null);
}

export function submitIdea(title: string, explanation: string, category: string, publicName: boolean, requestId: string, handle: string) {
  return call("submit", {
    title, explanation, category, public_name: publicName, request_id: requestId,
    ...(publicName ? { expected_handle: handle } : {}),
  });
}

export function approveIdea(id: string, version: number) {
  return call("approve_revision", { id, version });
}

export function setIdeaFollow(itemId: string, following: boolean) {
  return call(following ? "follow" : "unfollow", { item_id: itemId });
}
