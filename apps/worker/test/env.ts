export const DB_NAME = 'flowledger_worker_test';
const host = process.env.TEST_PG_HOST ?? 'localhost:55432';
export const ADMIN_URL = `postgres://flowledger_owner:flowledger_owner_dev@${host}/flowledger`;
export const OWNER_URL = `postgres://flowledger_owner:flowledger_owner_dev@${host}/${DB_NAME}`;
export const APP_URL = `postgres://flowledger_app:flowledger_app_dev@${host}/${DB_NAME}`;
