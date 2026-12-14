export type Git = { branch: string; dirty: boolean } | null;
export type Env = { now: Date; git: Git };

export function render(_payload: unknown, _env: Env): string {
  return "";
}
