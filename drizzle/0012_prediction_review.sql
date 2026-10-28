CREATE TABLE "prediction_review" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"actor" text NOT NULL,
	"decision" text NOT NULL,
	"reason" text NOT NULL,
	"evidence_hash" text NOT NULL,
	"payload_hash" text NOT NULL,
	"previous_review_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prediction_review_request_uq" UNIQUE("run_id","request_id"),
	CONSTRAINT "prediction_review_decision_valid" CHECK ("prediction_review"."decision" IN ('APPROVED','REJECTED')),
	CONSTRAINT "prediction_review_reason_valid" CHECK (length(trim("prediction_review"."reason")) BETWEEN 10 AND 2000),
	CONSTRAINT "prediction_review_hash_valid" CHECK ("prediction_review"."evidence_hash" ~ '^[a-f0-9]{64}$' AND "prediction_review"."payload_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "prediction_review" ADD CONSTRAINT "prediction_review_run_id_prediction_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prediction_run"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prediction_review_run_date_idx" ON "prediction_review" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE TRIGGER prediction_frozen BEFORE UPDATE OR DELETE ON prediction_review
FOR EACH ROW EXECUTE FUNCTION prediction_reject_frozen_change();
--> statement-breakpoint
REVOKE ALL ON TABLE prediction_review FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powerbi_reader') THEN
  REVOKE ALL ON TABLE prediction_review FROM powerbi_reader;
 END IF;
END $$;
