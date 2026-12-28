// The ways into org registration (app/org/register.tsx).
//
// It used to be reachable only from Settings and from My Orgs' Manage mode, and
// Manage is hidden until you already run an org, so a first-time officer had to
// find it in Settings. The Orgs tab, an unclaimed org's page and Create's "Who's
// Posting?" now offer it too, but only to people who run no org: everyone else
// already has "+ Register new org" in Manage.

import { api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useQuery } from '@tanstack/react-query';
import { type Href, useRouter } from 'expo-router';
import { useCallback } from 'react';

/** What the form can be told up front, so an org's own page skips the search. */
export interface RegisterOrgPrefill {
  id: number;
  name: string;
  category: string | null;
  profile_picture: string | null;
}

/**
 * True once /orgs/mine has answered with no orgs. False while it loads or if it
 * fails, so the prompts never flash up for someone who already runs one.
 */
export function useRunsNoOrg(token: string | null): boolean {
  const mine = useQuery({
    queryKey: orgKeys.mine(),
    queryFn: () => api.get<{ organizations: { id: number }[] }>('/orgs/mine', { token }),
    enabled: !!token,
  });
  return mine.data?.organizations.length === 0;
}

/**
 * Opens the form. `from: 'create'` is the one origin it treats differently:
 * finishing returns to the half-made event with the new org selected. Every
 * other origin is simply "wherever Back goes".
 */
export function useOpenRegisterOrg() {
  const router = useRouter();
  return useCallback(
    ({ org, from }: { org?: RegisterOrgPrefill; from?: 'create' } = {}) => {
      router.push({
        pathname: '/org/register',
        params: {
          ...(from ? { from } : {}),
          ...(org
            ? {
                org: String(org.id),
                name: org.name,
                ...(org.category ? { category: org.category } : {}),
                ...(org.profile_picture ? { picture: org.profile_picture } : {}),
              }
            : {}),
        },
      } as Href);
    },
    [router],
  );
}
