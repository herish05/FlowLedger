-- Runtime application role: NOT the table owner and NOT a superuser, so RLS policies apply to it.
CREATE ROLE flowledger_app LOGIN PASSWORD 'flowledger_app_dev' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE flowledger_test OWNER flowledger_owner;
