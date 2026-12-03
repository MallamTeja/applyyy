/* Unit tests for operator authentication and session management.
 *
 * PURPOSE:
 * Verifies that auth helpers, operator default configuration and error formatting
 * behave deterministically under node:test.
 *
 * HOUSE STYLE:
 * Every assertion, declaration, and block carries an explicit comment explaining why.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as authModule from '../src/data/useAuth.ts';
import {
  formatAuthError,
} from '../src/data/useAuth.ts';

describe('operator authentication helpers', () => {
  it('exports no default operator email for the login page to pre-fill', () => {
    // Regression guard: a hard-coded address here was pre-filled and displayed on
    // the public login page, naming the account to attack before anyone signed in.
    assert.equal('DEFAULT_OPERATOR_EMAIL' in authModule, false);
  });

  it('formats null or undefined errors into a safe fallback message', () => {
    // Verifies null yields fallback message without throwing
    assert.equal(formatAuthError(null), 'An unknown authentication error occurred.');
    // Verifies undefined yields fallback message without throwing
    assert.equal(formatAuthError(undefined), 'An unknown authentication error occurred.');
  });

  it('extracts human-readable messages from error objects', () => {
    // Verifies standard error message field extraction
    const errorObj = { message: 'Invalid login credentials' };
    assert.equal(formatAuthError(errorObj), 'Invalid login credentials');
  });

  it('stringifies unexpected primitives safely', () => {
    // Verifies numeric or string primitives are stringified cleanly
    assert.equal(formatAuthError(403), '403');
    assert.equal(formatAuthError('Network timeout'), 'Network timeout');
  });
});
