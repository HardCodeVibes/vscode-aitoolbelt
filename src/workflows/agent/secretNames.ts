// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: which names of headers, fields and parameters look like they hold a credential.

/** Anywhere in a name. */
const SECRET_PART =
  /password|passwd|passphrase|passcode|pwd|token|secret|credential|authorization|cookie|jwt|bearer|signature|hmac|sess(?:ion)?id|(?:api|auth|access|private|session|signing|encryption|account|subscription|primary|secondary|master|functions|license|client|webhook)key|(?:auth|verification|otp|sms|access|recovery)code|samlresponse/;
/** Too short or too common to be searched inside of other names. */
const SECRET_NAMES: readonly string[] = ['xauth', 'pass', 'sig', 'otp', 'pin'];
/** Only as the last word of a name, for example "X-Shop-Session" or "connect.sid", but not "sessionCount". */
const LAST_WORDS: readonly string[] = ['session', 'sid', 'auth', 'csrf', 'xsrf', 'pin'];
/** Between two words: "-", "_" and all other signs, and before a capital letter in "userSession" or "XSid". */
const WORD_END = /[^\p{L}\d]+|(?<=[\p{Ll}\d])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u;
/** Names that only describe a credential. */
const DESCRIPTION =
  /(?:type|expir(?:es|y|ation)(?:in|at|on|date|time)?|lifetime|maxage|ttl|count|limit|length|ur[il]|endpoint|name|algorithm)$/;
/** Numbers of the APIs of language models, for example "max_output_tokens". */
const TOKEN_COUNT =
  /(?:max|total|used|remaining|prompt|completion|input|output|cached|reasoning)tokens$/;

/** Ignores all characters that are no letter or digit, and the case, except to find the last word. */
export function looksSecret(name: string): boolean {
  const plain = name.toLowerCase().replace(/[^\p{L}\d]/gu, '');
  return (
    (SECRET_PART.test(plain) || SECRET_NAMES.includes(plain) || endsWithSecretWord(name)) &&
    !DESCRIPTION.test(plain) &&
    !TOKEN_COUNT.test(plain)
  );
}

function endsWithSecretWord(name: string): boolean {
  const last = name.split(WORD_END).findLast((word) => word !== '');
  return last !== undefined && LAST_WORDS.includes(last.toLowerCase());
}
