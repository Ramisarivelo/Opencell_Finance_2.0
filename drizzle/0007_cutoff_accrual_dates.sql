ALTER TABLE "fae_accrual" ADD COLUMN "invoice_date" date;--> statement-breakpoint
ALTER TABLE "fae_accrual" ADD COLUMN "payment_delay_days" integer;--> statement-breakpoint
ALTER TABLE "fae_accrual" ADD COLUMN "date_payment_expected" date;