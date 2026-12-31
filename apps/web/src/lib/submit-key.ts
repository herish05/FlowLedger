'use client';

import * as React from 'react';
import { newIdempotencyKey } from './utils';

/**
 * The `Idempotency-Key` of one form submission.
 *
 * Keep the key until the server confirms the save. A refused request frees its key on the server, so the
 * corrected form can go out with the same key. When the answer was lost (no network, timeout), the same key
 * lets the server see that the first try was already saved, even if the form was changed in between.
 * Making a new key after an error is what creates duplicates.
 */
export function useSubmitKey() {
  const [submitKey] = React.useState(() => {
    let key = newIdempotencyKey();
    return {
      headers: () => ({ 'Idempotency-Key': key }),
      /** Call only after a confirmed save, or when the user starts a new record. */
      renew: () => {
        key = newIdempotencyKey();
      },
    };
  });
  return submitKey;
}
