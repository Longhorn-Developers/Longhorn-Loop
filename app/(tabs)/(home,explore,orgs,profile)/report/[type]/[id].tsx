// Report a person, an organization or an org's post: /report/user/12,
// /report/org/3, /report/post/40?orgId=3. Events keep event/[id]/report.
//
// The confirmation replaces the form in place instead of being its own route
// like the event one: the profile or org page behind it still exists, so Done
// just goes back to it.

import ReportForm, { type ReportInput } from '@/app/components/ReportForm';
import ProfileEmptyState from '@/app/components/profile/ProfileEmptyState';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { REPORT_REASONS_BY_TARGET, isReportTarget, type ReportTarget } from '@/shared/reports';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const TITLES: Record<ReportTarget, string> = {
  user: 'Why are you reporting this person?',
  org: 'Why are you reporting this organization?',
  post: 'Why are you reporting this update?',
};

const DONE_BODY: Record<ReportTarget, string> = {
  user: 'We’ll review it soon. If you don’t want to see this person, you can also block them from their profile.',
  org: 'We’ll review it soon. The organization won’t be told who reported it.',
  post: 'We’ll review it soon. You won’t see this update anymore.',
};

export default function ReportScreen() {
  const { type, id, orgId } = useLocalSearchParams<{ type: string; id: string; orgId?: string }>();
  const router = useRouter();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const queryClient = useQueryClient();
  const target = isReportTarget(type) ? type : null;

  const submit = useMutation({
    mutationFn: (input: ReportInput) =>
      api.post('/reports', {
        token,
        body: { target_type: target, target_id: Number(id), ...input },
      }),
    onSuccess: () => {
      // The server leaves a reported post out of this person's feed.
      if (target === 'post' && orgId) {
        queryClient.invalidateQueries({ queryKey: orgKeys.posts(Number(orgId)) });
      }
    },
    onError: (err) => console.error('Report request failed:', err),
  });

  if (target && !submit.isSuccess) {
    return (
      <ReportForm
        title={TITLES[target]}
        reasons={REPORT_REASONS_BY_TARGET[target]}
        submitting={submit.isPending}
        failed={submit.isError}
        onSubmit={(input) => submit.mutate(input)}
      />
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor">
      <View className="flex-1 items-center justify-center gap-[20px] px-[32px]">
        <ProfileEmptyState
          title={target ? 'Thanks for your report' : 'Nothing to report here'}
          body={target ? DONE_BODY[target] : undefined}
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => router.back()}
          className="min-h-control items-center justify-center rounded-[8px] bg-lhlBurntOrange px-[32px]"
        >
          <Text className="font-roboto-semibold text-control text-white">Done</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}
