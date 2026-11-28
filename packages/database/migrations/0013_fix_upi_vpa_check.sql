-- PostgreSQL regex repetition counts are limited to 255; {2,256} failed at evaluation time.
ALTER TABLE organizations DROP CONSTRAINT organizations_upi_vpa_valid;--> statement-breakpoint
ALTER TABLE organizations ADD CONSTRAINT organizations_upi_vpa_valid
  CHECK (upi_vpa IS NULL OR upi_vpa ~ '^[A-Za-z0-9._-]{2,200}@[A-Za-z][A-Za-z0-9]{1,63}$');
