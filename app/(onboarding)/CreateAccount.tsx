import { useOnboarding } from '@/app/context/OnboardingContext';
import LhlSearchIcon from '@/assets/icons/LhlSearchIcon';
import { useThemeColors } from '@/app/lib/themeColors';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import InlineAlert from '../components/alerts/InlineAlert';
import PrimaryButton from '../components/buttons/PrimaryButton';
import DropdownMultiSelectField from '../components/inputs/DropdownMultiSelectField';
import DropdownSelectField from '../components/inputs/DropdownSelectField';
import SearchablePillDropdownField from '../components/inputs/SearchablePillDropdownField';
import { majorsForYear, partitionMajorsForYear } from '@/app/lib/majors';
import { YEAR_OPTIONS } from '@/app/lib/yearOptions';
import FlowLayout from '../components/layouts/FlowLayout';

const UNIQUE_CLASS_OPTIONS = ['First Generation', 'International', 'Transfer', 'Not Applicable'];

// Which field the inline alert is complaining about, rather than the message
// itself. Tracking the field is what lets the alert clear the moment that field
// is satisfied — see the effect below.
type ErrorField = 'majors' | 'year' | 'unique';

const ERROR_MESSAGES: Record<ErrorField, string> = {
  majors: 'Please select at least one major.',
  year: 'Please select your year classification.',
  unique: 'Please select at least one unique classification.',
};

export default function CreateAccount() {
  const colors = useThemeColors();
  const router = useRouter();
  const { update, reset } = useOnboarding();

  const [errorField, setErrorField] = useState<ErrorField | null>(null);

  const [selectedMajors, setSelectedMajors] = useState<string[]>([]);

  const [yearOpen, setYearOpen] = useState(false);
  const [selectedYear, setSelectedYear] = useState('');

  const [uniqueOpen, setUniqueOpen] = useState(false);
  const [selectedUnique, setSelectedUnique] = useState<string[]>([]);

  // Majors the last year change dropped, so the screen can say so (LOOP-299).
  const [droppedMajors, setDroppedMajors] = useState<string[]>([]);

  // Year decides which major list is offered, so it is asked first. Switching
  // between undergraduate and graduate drops the picks the new list doesn't
  // have, and says which, instead of keeping a value that can't be re-picked.
  const handleYearSelect = (year: string) => {
    setSelectedYear(year);
    const { kept, removed } = partitionMajorsForYear(selectedMajors, year);
    setSelectedMajors(kept);
    setDroppedMajors(removed);
  };

  // The alert names one specific field, so it has to go the moment that field is
  // filled in — not on the next Next press. Bug bash: "after selecting a major,
  // 'Please select at least one major' error should disappear but stays
  // persistent." Leaving a satisfied requirement on screen reads as the app
  // having failed to register the choice.
  useEffect(() => {
    if (!errorField) return;
    const satisfied =
      errorField === 'majors'
        ? selectedMajors.length > 0
        : errorField === 'year'
          ? selectedYear !== ''
          : selectedUnique.length > 0;
    if (satisfied) setErrorField(null);
  }, [errorField, selectedMajors, selectedYear, selectedUnique]);

  // The first unfilled field, in the same order as the fields on screen: year,
  // then majors, then unique classification. One source for both the alert a
  // press raises and the Next button's screen-reader hint, so they can't
  // disagree about what's missing.
  const missingField: ErrorField | null =
    selectedYear === ''
      ? 'year'
      : selectedMajors.length === 0
        ? 'majors'
        : selectedUnique.length === 0
          ? 'unique'
          : null;

  const handleSubmit = () => {
    if (missingField) {
      setErrorField(missingField);
      return;
    }

    setErrorField(null);

    update({
      selectedMajors,
      selectedYear,
      uniqueClassification: selectedUnique,
    });

    router.push('/InterestSelection');
  };

  const allFilled = missingField === null;

  // index.tsx REDIRECTS here to resume onboarding, which replaces the route
  // rather than pushing — so there's no history and back() would dispatch an
  // unhandled GO_BACK. Backing out then means abandoning the half-finished
  // signup: reset() clears secure storage too, without which index.tsx would
  // read the same token and redirect straight back.
  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    reset();
    router.replace('/');
  };

  return (
    <FlowLayout
      title="Begin Your Journey"
      subTitle="Let's create your account!"
      onBackPress={handleBack}
      showProgressBar={true}
      step={1}
      totalSteps={4}
      footer={
        <View className="mt-[16px] mb-[42px]">
          {/* Deliberately NOT disabled while the form is incomplete: pressing
              it is how the screen points at the missing field (the alert
              above). So it stays a live button in the unfilled-but-live look,
              and the hint tells a screen-reader user up front what a press
              will complain about instead of making them find out. */}
          <PrimaryButton
            label="Next"
            isFilled={allFilled}
            onPress={handleSubmit}
            accessibilityHint={missingField ? ERROR_MESSAGES[missingField] : undefined}
          />
        </View>
      }
    >
      {errorField ? (
        <View className="mt-4">
          <InlineAlert message={ERROR_MESSAGES[errorField]} />
        </View>
      ) : null}

      {/* Year first: it decides whether the major list is undergraduate or
          graduate (LOOP-299). */}
      <View className="mt-[42px]">
        <DropdownSelectField
          label="Year Classification"
          placeholder="Select year"
          options={YEAR_OPTIONS}
          selectedValue={selectedYear}
          onSelect={handleYearSelect}
          isOpen={yearOpen}
          onToggle={() => {
            setYearOpen(!yearOpen);
          }}
        />
      </View>

      <View className="mt-[16px]">
        <SearchablePillDropdownField
          label="Major(s)"
          // The icon's own default is '#000', which vanished in dark mode.
          leftIcon={<LhlSearchIcon color={colors.ink} />}
          placeholder={selectedYear ? 'Search for your major...' : 'Select your year first'}
          disabled={!selectedYear}
          options={[...majorsForYear(selectedYear)]}
          selectedValues={selectedMajors}
          onSelect={(values) => {
            setSelectedMajors(values);
            setDroppedMajors([]);
          }}
        />
        {droppedMajors.length > 0 ? (
          <View className="mt-2">
            <InlineAlert
              message={`Removed ${droppedMajors.join(', ')}: not offered for ${selectedYear} students. Pick again below.`}
            />
          </View>
        ) : null}
      </View>

      <View className="mt-[16px]">
        <DropdownMultiSelectField
          label="Unique Classification"
          placeholder="Select all that apply"
          options={UNIQUE_CLASS_OPTIONS}
          selectedValues={selectedUnique}
          onSelect={setSelectedUnique}
          isOpen={uniqueOpen}
          onToggle={() => {
            setUniqueOpen(!uniqueOpen);
          }}
        />
      </View>
    </FlowLayout>
  );
}
