export const TEST_OWNER_URL =
  process.env.TEST_DATABASE_OWNER_URL ?? 'postgres://flowledger_owner:flowledger_owner_dev@localhost:55432/flowledger_test';
export const TEST_APP_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://flowledger_app:flowledger_app_dev@localhost:55432/flowledger_test';
