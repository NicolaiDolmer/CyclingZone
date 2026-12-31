export const TEAM_PAUSED = "team_paused";

export async function isTeamPausedResponse(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  const data = await response.json().catch(() => null);
  return data?.errorCode === TEAM_PAUSED;
}
