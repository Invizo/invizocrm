import { useQuery } from "@tanstack/react-query";
import type { TeamRow } from "@/lib/workspace/teams";
import { request } from "@/lib/http/client";
import type { InvitationRow, PersonRow } from "@/lib/workspace/people";
import type { RoleRow } from "@/lib/workspace/roles";

export type { TeamRow } from "@/lib/workspace/teams";
export type RolesData = { roles: RoleRow[]; baselineRoleId: string | null; removeCreated: boolean };

export const PEOPLE_KEY = ["people"];
export const TEAMS_KEY = ["teams"];
export const ROLES_KEY = ["roles"];
/** People, teams and roles name each other, so a change to one refreshes all three. */
export const ACCESS_KEYS = [PEOPLE_KEY, TEAMS_KEY, ROLES_KEY];

export const usePeople = () =>
  useQuery({
    queryKey: PEOPLE_KEY,
    queryFn: () => request<{ people: PersonRow[]; invitations: InvitationRow[] }>("/api/people"),
  });
export const useTeams = () =>
  useQuery({
    queryKey: TEAMS_KEY,
    queryFn: () => request<{ teams: TeamRow[]; websites: { id: number; name: string }[] }>("/api/teams"),
  });
export const useRoles = () => useQuery({ queryKey: ROLES_KEY, queryFn: () => request<RolesData>("/api/roles") });
