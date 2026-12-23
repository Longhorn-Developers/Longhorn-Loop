// People tab of the org console (LOOP-361 shell).
//
// Figma: People · Members 10463:40325, Officers 10463:40486, Join requests
// 10463:40658. Three segments over one tab, because the console now has two
// kinds of people: the OFFICER team (org_members, admin | editor — the people
// who run the console) and regular MEMBERS (org_memberships, LOOP-336 — the
// people who joined the club). The old console's Members tab was only ever
// the officer team, which is why its content lands under Officers.
//
// Requests is OrgJoinRequestsSection (LOOP-367); Members is
// OrgMembersSection (LOOP-378). The segment label's member count reads the
// unfiltered /memberships entry, the same cache entry Members opens on.

import { SegmentedControl } from '@/app/components/org/console/ConsoleUi';
import OrgJoinRequestsSection from '@/app/components/org/console/OrgJoinRequestsSection';
import OrgMembersSection from '@/app/components/org/console/OrgMembersSection';
import OrgOfficersSection from '@/app/components/org/console/OrgOfficersSection';
import type {
  JoinRequestsResponse,
  MembershipsResponse,
} from '@/app/components/org/console/consoleTypes';
import { api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { View } from 'react-native';

export type PeopleSegment = 'members' | 'officers' | 'requests';

export function isPeopleSegment(value: string | undefined): value is PeopleSegment {
  return value === 'members' || value === 'officers' || value === 'requests';
}

export default function OrgConsolePeopleTab({
  orgId,
  orgName,
  token,
  segment,
  onSegmentChange,
  onLeft,
}: {
  orgId: number;
  /** For the Members segment's share sheet. */
  orgName: string;
  token: string | null;
  segment: PeopleSegment;
  onSegmentChange: (segment: PeopleSegment) => void;
  /** After Leave Organization succeeds; the console navigates away. */
  onLeft: () => void;
}) {
  const enabled = !!token && Number.isFinite(orgId);

  const memberships = useQuery({
    queryKey: orgKeys.memberships(orgId, {}),
    queryFn: () => api.get<MembershipsResponse>(`/orgs/${orgId}/memberships`, { token }),
    enabled,
  });
  const requests = useQuery({
    queryKey: orgKeys.joinRequests(orgId, 'pending'),
    queryFn: () =>
      api.get<JoinRequestsResponse>(`/orgs/${orgId}/join-requests?status=pending`, { token }),
    enabled,
  });
  const officers = useQuery({
    queryKey: orgKeys.members(orgId),
    queryFn: () => api.get<{ members: unknown[] }>(`/orgs/${orgId}/members`, { token }),
    enabled,
  });

  // "Members · 142", with the count dropped rather than shown as 0 while it
  // loads — "Members · 0" for a beat reads as an empty club.
  const label = (name: string, count: number | undefined) =>
    count === undefined ? name : `${name} · ${count}`;

  return (
    <View className="gap-[24px]">
      <SegmentedControl
        value={segment}
        onChange={onSegmentChange}
        segments={[
          { key: 'members', label: label('Members', memberships.data?.counts.all) },
          { key: 'officers', label: label('Officers', officers.data?.members.length) },
          { key: 'requests', label: label('Requests', requests.data?.counts.pending) },
        ]}
      />

      {segment === 'officers' ? (
        <OrgOfficersSection orgId={orgId} orgName={orgName} token={token} onLeft={onLeft} />
      ) : segment === 'members' ? (
        <OrgMembersSection orgId={orgId} orgName={orgName} token={token} />
      ) : (
        <OrgJoinRequestsSection orgId={orgId} token={token} />
      )}
    </View>
  );
}
