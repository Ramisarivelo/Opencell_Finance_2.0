/** Fixed SQL shared by the versioned migration and local PGlite schema setup. */
export const PREDICTION_ARCHIVE_GUARDS_SQL = `
CREATE OR REPLACE FUNCTION prediction_reject_frozen_change() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'PREDICTION_FROZEN_RECORD';
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prediction_protect_run() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PREDICTION_RUN_RETENTION_HOLD'; END IF;
  IF (to_jsonb(OLD) - 'state') IS DISTINCT FROM (to_jsonb(NEW) - 'state') THEN
    RAISE EXCEPTION 'PREDICTION_FROZEN_RUN';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DO $$ DECLARE item text; BEGIN
  FOREACH item IN ARRAY ARRAY['prediction_archive','prediction_archive_chunk','prediction_snapshot','prediction_event','prediction_event_scenario','prediction_observation'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS prediction_frozen ON %I', item);
    EXECUTE format('CREATE TRIGGER prediction_frozen BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION prediction_reject_frozen_change()', item);
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', item);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powerbi_reader') THEN
      EXECUTE format('REVOKE ALL ON TABLE %I FROM powerbi_reader', item);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS prediction_frozen_run ON prediction_run;
--> statement-breakpoint
CREATE TRIGGER prediction_frozen_run BEFORE UPDATE OR DELETE ON prediction_run
FOR EACH ROW EXECUTE FUNCTION prediction_protect_run();
--> statement-breakpoint
REVOKE ALL ON TABLE prediction_run FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powerbi_reader') THEN
    REVOKE ALL ON TABLE prediction_run FROM powerbi_reader;
  END IF;
END $$;
--> statement-breakpoint
`;

/**
 * INT05 protects the queue identity and the immutable engine results. The job
 * state/progress/lease columns stay mutable; its identity and idempotency key do
 * not. Results are frozen exactly like INT03 archives.
 */
export const PREDICTION_JOB_GUARDS_SQL = `
CREATE OR REPLACE FUNCTION prediction_protect_job() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PREDICTION_JOB_RETENTION_HOLD';
  END IF;
  IF (to_jsonb(OLD) - ARRAY['prepared_run_id','available_at','state','progress_current','progress_total','updated_at','started_at','finished_at','heartbeat_at','lease_owner','lease_expires_at','attempts','cancel_requested_at','error_code'])
     IS DISTINCT FROM
     (to_jsonb(NEW) - ARRAY['prepared_run_id','available_at','state','progress_current','progress_total','updated_at','started_at','finished_at','heartbeat_at','lease_owner','lease_expires_at','attempts','cancel_requested_at','error_code']) THEN
    RAISE EXCEPTION 'PREDICTION_JOB_IDENTITY_FROZEN';
  END IF;
  IF OLD.prepared_run_id IS NOT NULL AND OLD.prepared_run_id IS DISTINCT FROM NEW.prepared_run_id THEN
    RAISE EXCEPTION 'PREDICTION_JOB_RUN_BINDING_FROZEN';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS prediction_protect_job ON prediction_job;
--> statement-breakpoint
CREATE TRIGGER prediction_protect_job BEFORE UPDATE OR DELETE ON prediction_job
FOR EACH ROW EXECUTE FUNCTION prediction_protect_job();
--> statement-breakpoint
DROP TRIGGER IF EXISTS prediction_frozen ON prediction_result;
--> statement-breakpoint
CREATE TRIGGER prediction_frozen BEFORE UPDATE OR DELETE ON prediction_result
FOR EACH ROW EXECUTE FUNCTION prediction_reject_frozen_change();
--> statement-breakpoint
REVOKE ALL ON TABLE prediction_job FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE prediction_result FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powerbi_reader') THEN
    REVOKE ALL ON TABLE prediction_job FROM powerbi_reader;
    REVOKE ALL ON TABLE prediction_result FROM powerbi_reader;
  END IF;
END $$;
--> statement-breakpoint
`;
/** INT08/INT09 append-only review and prospective monitoring, also on local schema push. */
export const PREDICTION_MONITORING_GUARDS_SQL = `
DO $$ DECLARE item text; BEGIN
 FOREACH item IN ARRAY ARRAY['prediction_review','prediction_t15_register','prediction_t15_batch','prediction_t15_signature'] LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS prediction_frozen ON %I',item);
  EXECUTE format('CREATE TRIGGER prediction_frozen BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION prediction_reject_frozen_change()',item);
  EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC',item);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powerbi_reader') THEN
   EXECUTE format('REVOKE ALL ON TABLE %I FROM powerbi_reader',item);
  END IF;
 END LOOP;
END $$;
`;
