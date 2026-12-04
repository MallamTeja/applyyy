// Rejection PHRASING coverage: real wordings ATS rejections use, and look-alikes that must not
// be read as rejections.
//
// WHY A SEPARATE FILE: email.test.ts covers the parser and the decision engine's precedence;
// this file is a phrasing table, which grows independently and reads best as one list.
//
// WHY THE NEGATIVES MATTER MORE THAN THE POSITIVES: `rejected` is terminal (the graph has no
// edge out) and rejection OVERRIDES an interview verdict in classifyEmail, so a false rejection
// silently kills a live application. A missed rejection only leaves a row waiting for a human.
// Added 2026-10-06 for the misses logged in 113bf60.
import { test } from "node:test";
// Strict, so a mismatch is never papered over by coercion.
import assert from "node:assert/strict";
// The entrypoint the intake path uses: parse, then classify.
import { classifyRawEmail } from "./classifier.ts";
// The live terminal gate, imported rather than copied, so a change to it re-checks these rows.
import { TERMINAL_MIN_CONFIDENCE } from "../../email-tracker-intake/decide.ts";

// Classify a body under a neutral subject and an employer sender. The subject is deliberately
// NOT "Update on your application", whose corroborating weight would blur what the body alone does.
function classifyBody(body: string) {
  // One fixed envelope, so the body is the only variable in every case below.
  return classifyRawEmail({ subject: "Hello", body, sender: "recruiting@acme.com" });
}

// Rejections that matched NO strong signal before 2026-10-06. Each must clear the terminal gate
// on its own: these are decisions, not tone.
const MUST_REJECT: readonly string[] = [
  // No "Unfortunately," opener: the decision phrase alone used to match nothing.
  "We have decided to move forward with other candidates whose experience more closely matches the role.",
  // Contraction of the same, ASCII apostrophe.
  "We've decided to move forward with other candidates.",
  // Same, typographic apostrophe, which mail clients substitute freely.
  "We’ve decided to move forward with other candidates.",
  // Base form "move forward with", future tense.
  "We will move forward with other applicants for this position.",
  // "another candidate", singular, with "go forward".
  "After careful consideration, we've decided to go forward with another candidate.",
  // Contraction "won't be moving forward", with an application object.
  "We won't be moving forward with your application.",
  // Contraction "aren't moving forward", with a time object.
  "We aren't moving forward at this time.",
  // "we're unable to" after the opener.
  "Unfortunately, we're unable to move forward with your candidacy at this time.",
  // "are not able to offer you" after the opener.
  "Unfortunately, we are not able to offer you a position.",
  // S38 (2026-12-04): real phrasings that still matched no strong rule. Each row is one miss.
  // "made the tough choice not to": a refusal headed by "choice", not "decided".
  "We have made the tough choice not to move forward with your application.",
  // "made the difficult decision not to": the noun form of "decided not to".
  "We made the difficult decision not to move forward with your candidacy.",
  // UK wording: "progressing" instead of "moving forward".
  "We will not be progressing your application.",
  // Negated offer with no "Unfortunately," opener in front of it.
  "We are unable to offer you a position.",
  // "regret that" (not "regret to inform") followed by a negated offer.
  "We regret that we are unable to offer you the role.",
  // Active-voice closure: "we have filled the position" instead of "has been filled".
  "We have filled the position.",
  // Passive non-selection with "for further consideration".
  "Your application was not selected for further consideration.",
  // Passive non-selection with "to move forward".
  "You were not selected to move forward.",
  // "move ahead" synonym for "move forward", with other candidates as the object.
  "We've chosen to move ahead with other candidates.",
  // "won't be moving ahead": the contracted negation with the "ahead" synonym.
  "We won't be moving ahead with your application.",
  // Other candidates described by a relative clause instead of the word "other".
  "We have decided to move forward with candidates whose qualifications more closely match our needs.",
  // Same relative-clause shape with "pursue" and "experience".
  "We have decided to pursue candidates whose experience more closely aligns with the role.",
  // Idiom for choosing someone else, with no candidate noun at all.
  "We've decided to go in a different direction.",
  // "not able to move forward" with no opener.
  "We are not able to move forward with your application.",
  // "not able to proceed with your candidacy" with no opener.
  "We are not able to proceed with your candidacy.",
  // Outcome stated about the application itself: "has not been successful".
  "Your application has not been successful.",
  // Same outcome as an adjective: "was unsuccessful".
  "Unfortunately, your application was unsuccessful.",
  // UK wording: "taking your application further".
  "We will not be taking your application further.",
  // "move on with other candidates" synonym after the opener.
  "Unfortunately, we have decided to move on with other candidates.",
  // S38 live misses (verbatim from email_events, 2026-12-04): real rejections the tracker left unread.
  // Live: "made the tough choice not to" after an opener the classifier does not know.
  "After a thorough review of applications, we've made the tough choice not to move forward with your candidacy for the Software Engineering MTS_Workday Finance role.",
  // Live: present perfect "has not been selected to move to the next stage".
  "At this time, your application has not been selected to move to the next stage in the hiring process for the DevOps Engineering.",
  // Live: an adverb ("sadly") between "are" and "unable".
  "however, we are sadly unable to move forward with your candidacy. Having carefully reviewed many applications for this position, there are candidates whose profiles are more closely aligned with our requirements.",
];

// Look-alikes that share the verbs but not the decision. None may be classified `rejected` at all.
const MUST_NOT_REJECT: readonly string[] = [
  // Enthusiastic "move forward with your application": the object is the candidate, not others.
  "We're excited to move forward with your application!",
  // "decided to move forward with you": an advancement, phrased like a decision.
  "We've decided to move forward with you to the next round.",
  // "won't be able to" a meeting: a scheduling conflict, not a verdict.
  "We won't be able to make Thursday, can we reschedule?",
  // WAS A LIVE FALSE REJECTION before 2026-10-06: "decided" was accepted with no object.
  "After careful consideration, we have decided to move forward with your application to the onsite.",
  // WAS A LIVE FALSE REJECTION: "cannot move" matched a moved interview slot.
  "Unfortunately, we cannot move your interview to Friday.",
  // Opener plus a scheduling conflict: tone word only.
  "Unfortunately, we won't be able to meet on Thursday; could we reschedule?",
  // "not be moving forward with" a STEP, not the candidate: postponement, not rejection.
  "We will not be moving forward with the onsite until the hiring manager returns.",
  // S38 (2026-12-04): collisions for the widened rules. Every one is good news and must stay so.
  // "move forward with your application" to a round: advancement, same verb as the misses.
  "We'd like to move forward with your application to the next round",
  // "made the tough choice" WITHOUT "not": the S38 choice rule must need the negation.
  "The team has made the tough choice to move forward with you!",
  // "moving forward with your candidacy" plus an interview: advancement.
  "We will be moving forward with your candidacy and would like to schedule an interview",
  // OTHER candidates not selected: the candidate is the one selected.
  "Other candidates were not selected; we are excited to invite you to the final round",
  // WAS A FALSE REJECTION at 1.0 before S38: "decided not to proceed with OTHER candidates" is an offer.
  "We are pleased to offer you the position. We have decided not to proceed with other candidates.",
  // A job-board listing notice, not a decision on this candidate; no "no longer available" rule exists.
  "This role is no longer available on our job board? Check out these similar jobs",
  // "successfully submitted" must not read as the S38 "not been successful" rule.
  "Your application has been successfully submitted",
  // S38 live traps (verbatim from email_events, 2026-12-04): acknowledgements that only DESCRIBE
  // a rejection that has not happened. The S38 rules must not read a conditional as a verdict.
  // Lever/Greenhouse ack: "IF you are not selected" is a hypothetical.
  "Thank you for applying. If you are not selected for this position, keep an eye on our jobs page for other roles.",
  // HackerRank ack: "it MEANS we are unable" explains a future silence, it is not a decision.
  "Thank you for applying. If you do not hear back, it means we are unable to proceed with your application at this time.",
  // IBM assessment invite: "unable to respond" is about a mailbox, not the candidate.
  "Please note we are unable to respond from this address.",
  // Non-job mail: the opener plus a closed ticket is no decision on any application.
  "Unfortunately, this ticket has been closed.",
  // S38 round 2 (review of the round-1 rules, 2026-12-04): each row beat a round-1 S38 rule.
  // Negated offer bound to ONE location, then an interview elsewhere: the clause does not end at "position".
  "We are not able to offer you a position in London, but we'd love to interview you for our Bangalore team.",
  // Negated offer for one role, then a direct invitation: the invite must win over an S38 rule.
  "We are unable to offer you the role you applied for, however we'd like to invite you to interview for a different team.",
  // "not selected for" one role, then an interview for another: object continues, plus a direct invite.
  "Your profile was not selected for the Backend role but we would like to consider you for the Platform role. Please schedule an interview.",
  // "Previously ... not selected": a past state that the invitation now reverses.
  "Previously your application was not selected, but now the team would like to invite you to an interview.",
  // "filled the position you interviewed for in Pune", then an offer: an offer email.
  "We have now filled the position you interviewed for in Pune, but we'd like to offer you the position in Hyderabad.",
  // "Unless we have filled the position": a condition, not news.
  "Unless we have filled the position, we will reach out to schedule an interview.",
  // "go in a different direction WITH the team structure" inside an offer: not about candidates.
  "We are pleased to offer you the position. We decided to go in a different direction with the team structure, so you'll report to Ana.",
  // "taking ... further for the London role, but" then an interview: one role closed, another open.
  "We won't be taking your application any further for the London role, but please schedule an interview for Bangalore.",
  // "not selected for the morning slot": a scheduling detail, the interview stands.
  "You were not selected for the morning slot, so we've moved your interview to 3pm.",
  // "unsuccessful in uploading": a technical failure, not an outcome.
  "Your application was unsuccessful in uploading. Please try again.",
  // "filled the position of hiring manager": another hire, who will interview the reader.
  "We have filled the position of hiring manager, who will interview you next week.",
  // "candidates who impressed us ... includes you": the relative clause selects the reader.
  "Congratulations! We have decided to move forward with candidates who impressed us, and that includes you.",
  // "not able to proceed ... until": a blocked step, not a verdict.
  "We are not able to proceed with your application until you complete the HackerRank assessment.",
  // "not be moving ahead ... until": a postponement, with a confirmed interview.
  "We will not be moving ahead with your application until your references are back; your interview is confirmed for Monday.",
  // "not be progressing ... at this time without": a missing document, not a verdict.
  "We will not be progressing your application at this time without your signed consent form.",
  // Job-board digest: "choice not to proceed" with no object naming the reader's application.
  "Hiring managers made the tough choice not to proceed. Jobs for you",
  // "decision not to move forward with the ROLE in Q1": a requisition paused, interview rescheduled.
  "Our team has made the difficult decision not to move forward with the role in Q1; we will reschedule your interview in Q2.",
  // LIVE FALSE REJECTION (Recruitee receipt 9ab2b073, round 1): "assume that ... was not successful" is a hypothetical.
  "Your application has been successfully submitted. If you do not hear from us within four weeks, please assume that your application was not successful this time.",
  // "not to proceed with ANY other candidates" plus an offer: refusing others is choosing the reader.
  "We have decided not to proceed with any other candidates; we would like to extend you an offer of employment.",
];

// One test per phrase, so a failure names the exact wording that regressed.
for (const body of MUST_REJECT) {
  // The phrase is the test name: the red line in a run is the email that broke.
  test(`rejects: ${body}`, () => {
    // Classify the phrase alone.
    const result = classifyBody(body);
    // It must be a rejection...
    assert.equal(result.outcome, "rejected", `matched: ${result.matchedSignals.join(", ")}`);
    // ...strong enough to move a status, i.e. a strong phrase fired, not a sum of weak ones.
    assert.ok(result.confidence >= TERMINAL_MIN_CONFIDENCE, `confidence ${result.confidence}`);
  });
}

// One test per look-alike, for the same reason.
for (const body of MUST_NOT_REJECT) {
  // Named by phrase, so the false rejection is readable in the run output.
  test(`does not reject: ${body}`, () => {
    // Classify the look-alike alone.
    const result = classifyBody(body);
    // Not even the moderate (stored, unmoved) band: a look-alike must not read as a rejection.
    assert.notEqual(result.outcome, "rejected", `matched: ${result.matchedSignals.join(", ")} at ${result.confidence}`);
  });
}
