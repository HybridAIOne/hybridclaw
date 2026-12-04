/**
 * A ClawHub listing identifies a skill by publisher and slug. Parsing a link
 * names a registry resource only. It never authorizes or initiates an import.
 */
import { SkillImportError } from './skill-errors.js';

export interface ClawHubSkillImportSource {
  kind: 'clawhub';
  displaySource: string;
  owner: string | null;
  slug: string;
}

const QUALIFIED = /^@([\w.-]+)\/([\w.-]+)$/;
const LISTING =
  /^https:\/\/clawhub\.ai\/([\w.-]+)\/skills\/([\w.-]+)\/?(?:[?#][^\s]*)?$/i;

// A complete listing is a supplied resource, including when the user asks a
// question about it. Its presence alone never selects a command.
export function hasClawHubListing(text: string): boolean {
  return (text.match(/https:\/\/[^\s<>()[\]`"']+/gi) ?? []).some((url) =>
    LISTING.test(url.replace(/[.,;!]+$/, '')),
  );
}

function validPart(value: string): boolean {
  return /^[\w-][\w.-]*$/.test(value);
}

export function parseClawHubSource(
  input: string,
): ClawHubSkillImportSource | null {
  const shorthand = input.startsWith('clawhub/');
  const ref = shorthand
    ? input.slice('clawhub/'.length).replace(/\/+$/, '')
    : input;
  const qualified =
    shorthand || ref.startsWith('@') ? QUALIFIED.exec(ref) : LISTING.exec(ref);
  if (!qualified && !shorthand) return null;
  const owner = qualified?.[1] ?? null;
  const slug = qualified?.[2] ?? ref;
  if (!validPart(slug) || (owner !== null && !validPart(owner))) {
    throw new SkillImportError(
      'Invalid ClawHub source. Use a ClawHub listing URL, clawhub/<slug>, or clawhub/@<owner>/<slug>.',
    );
  }
  return { kind: 'clawhub', displaySource: input, owner, slug };
}
