// Whose picture shows beside a mail: a teammate's own, found by their address. Anyone else
// shows their initials.

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { q } from "@/lib/queries";
import { normEmail } from "./recipients";

/** Teammates' pictures by address, lowercased. */
export function useMemberPictures(): ReadonlyMap<string, string> {
  const { data: members } = useQuery(q.members());
  return useMemo(() => new Map((members ?? []).flatMap((m) => (m.user.avatar_url ? [[normEmail(m.user.email), m.user.avatar_url] as const] : []))), [members]);
}
