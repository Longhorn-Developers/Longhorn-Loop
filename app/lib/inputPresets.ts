// Keyboard and autofill settings for the kinds of text people type into
// forms, so every email or name field behaves the same way.
//
// WHY THIS EXISTS. Sign up and log in passed none of these, so the OS treated
// a UT email like a sentence: iOS capitalised the first letter, autocorrect
// "fixed" eids and "utexas" into dictionary words, and neither platform offered
// the saved address or the email keyboard. Spread a preset onto TextInputField
// (or a bare TextInput) instead of re-listing the props per screen:
//
//   <TextInputField {...EMAIL_INPUT} label="UT Email" ... />
//
// Each platform reads a different prop for the same idea, which is why both
// are set: iOS uses textContentType for AutoFill and the QuickType bar,
// Android and web use autoComplete, and inputMode picks the web keyboard.

import type { TextInputProps } from 'react-native';

type Preset = Pick<
  TextInputProps,
  | 'autoCapitalize'
  | 'autoCorrect'
  | 'spellCheck'
  | 'autoComplete'
  | 'textContentType'
  | 'keyboardType'
  | 'inputMode'
>;

/** An email address: no capitals, no autocorrect, @ on the keyboard, AutoFill. */
export const EMAIL_INPUT: Preset = {
  autoCapitalize: 'none',
  autoCorrect: false,
  spellCheck: false,
  autoComplete: 'email',
  textContentType: 'emailAddress',
  keyboardType: 'email-address',
  inputMode: 'email',
};

/**
 * Names: capitalise each word, but never autocorrect. Names aren't dictionary
 * words, and autocorrect is how "Aditi" becomes "Audit".
 */
export const GIVEN_NAME_INPUT: Preset = {
  autoCapitalize: 'words',
  autoCorrect: false,
  spellCheck: false,
  autoComplete: 'given-name',
  textContentType: 'givenName',
};

export const FAMILY_NAME_INPUT: Preset = {
  autoCapitalize: 'words',
  autoCorrect: false,
  spellCheck: false,
  autoComplete: 'family-name',
  textContentType: 'familyName',
};
