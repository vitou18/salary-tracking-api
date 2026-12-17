CREATE TYPE "public"."currency" AS ENUM('USD', 'KHR');--> statement-breakpoint
CREATE TYPE "public"."daily_limit_mode" AS ENUM('auto', 'custom');--> statement-breakpoint
CREATE TYPE "public"."income_mode" AS ENUM('fixed', 'monthly');--> statement-breakpoint
CREATE TYPE "public"."language" AS ENUM('en', 'km');--> statement-breakpoint
CREATE TYPE "public"."payment_method" AS ENUM('cash', 'card', 'bank', 'other');--> statement-breakpoint
CREATE TABLE "password_resets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" "citext" NOT NULL,
	"password_hash" text NOT NULL,
	"full_name" text NOT NULL,
	"default_currency" "currency" DEFAULT 'USD' NOT NULL,
	"language" "language" DEFAULT 'en' NOT NULL,
	"timezone" text DEFAULT 'Asia/Phnom_Penh' NOT NULL,
	"dark_mode" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" char(7) NOT NULL,
	"monthly_budget" numeric(14, 2),
	"budget_currency" "currency" DEFAULT 'USD' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categories_user_id_id_key" UNIQUE("user_id","id"),
	CONSTRAINT "categories_color_format" CHECK (color ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "categories_name_not_blank" CHECK (length(btrim(name)) > 0),
	CONSTRAINT "categories_budget_positive" CHECK (monthly_budget is null or monthly_budget > 0)
);
--> statement-breakpoint
CREATE TABLE "income_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"mode" "income_mode" DEFAULT 'fixed' NOT NULL,
	"default_usd" numeric(14, 2),
	"default_khr" numeric(14, 2),
	"payday" smallint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "income_settings_payday_range" CHECK (payday between 1 and 28),
	CONSTRAINT "income_settings_default_usd_nonneg" CHECK (default_usd is null or default_usd >= 0),
	CONSTRAINT "income_settings_default_khr_nonneg" CHECK (default_khr is null or default_khr >= 0)
);
--> statement-breakpoint
CREATE TABLE "monthly_incomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"month" date NOT NULL,
	"currency" "currency" NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monthly_incomes_month_is_first" CHECK (date_trunc('month', month) = month),
	CONSTRAINT "monthly_incomes_amount_nonneg" CHECK (amount >= 0)
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"name" text NOT NULL,
	"currency" "currency" NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"spent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"payment_method" "payment_method" DEFAULT 'cash' NOT NULL,
	"note" text,
	"recurring_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expenses_amount_positive" CHECK (amount > 0),
	CONSTRAINT "expenses_name_not_blank" CHECK (length(btrim(name)) > 0)
);
--> statement-breakpoint
CREATE TABLE "recurring_expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"name" text NOT NULL,
	"currency" "currency" NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"day_of_month" smallint NOT NULL,
	"payment_method" "payment_method" DEFAULT 'cash' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_run_month" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_expenses_day_range" CHECK (day_of_month between 1 and 28),
	CONSTRAINT "recurring_expenses_amount_positive" CHECK (amount > 0),
	CONSTRAINT "recurring_expenses_name_not_blank" CHECK (length(btrim(name)) > 0),
	CONSTRAINT "recurring_expenses_last_run_is_first" CHECK (last_run_month is null or date_trunc('month', last_run_month) = last_run_month)
);
--> statement-breakpoint
CREATE TABLE "alert_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"daily_limit_mode" "daily_limit_mode" DEFAULT 'auto' NOT NULL,
	"daily_limit_custom_usd" numeric(14, 2),
	"daily_limit_custom_khr" numeric(14, 2),
	"notify_daily_over" boolean DEFAULT true NOT NULL,
	"notify_category_over" boolean DEFAULT true NOT NULL,
	"monthly_threshold_pct" smallint DEFAULT 80 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_settings_threshold_allowed" CHECK (monthly_threshold_pct in (50, 80, 90, 100)),
	CONSTRAINT "alert_settings_daily_usd_positive" CHECK (daily_limit_custom_usd is null or daily_limit_custom_usd > 0),
	CONSTRAINT "alert_settings_daily_khr_positive" CHECK (daily_limit_custom_khr is null or daily_limit_custom_khr > 0),
	CONSTRAINT "alert_settings_custom_needs_amount" CHECK (daily_limit_mode <> 'custom'
          or daily_limit_custom_usd is not null
          or daily_limit_custom_khr is not null)
);
--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_settings" ADD CONSTRAINT "income_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monthly_incomes" ADD CONSTRAINT "monthly_incomes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_recurring_id_recurring_expenses_id_fk" FOREIGN KEY ("recurring_id") REFERENCES "public"."recurring_expenses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_fk" FOREIGN KEY ("user_id","category_id") REFERENCES "public"."categories"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_expenses" ADD CONSTRAINT "recurring_expenses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_expenses" ADD CONSTRAINT "recurring_expenses_category_fk" FOREIGN KEY ("user_id","category_id") REFERENCES "public"."categories"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_settings" ADD CONSTRAINT "alert_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "password_resets_token_hash_key" ON "password_resets" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "password_resets_user_id_idx" ON "password_resets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "password_resets_expires_at_idx" ON "password_resets" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "password_resets_one_live_per_user" ON "password_resets" USING btree ("user_id") WHERE used_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_user_name_key" ON "categories" USING btree ("user_id",lower("name"));--> statement-breakpoint
CREATE INDEX "categories_user_sort_idx" ON "categories" USING btree ("user_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "monthly_incomes_user_month_currency_key" ON "monthly_incomes" USING btree ("user_id","month","currency");--> statement-breakpoint
CREATE INDEX "monthly_incomes_user_month_idx" ON "monthly_incomes" USING btree ("user_id","month");--> statement-breakpoint
CREATE INDEX "expenses_user_spent_at_idx" ON "expenses" USING btree ("user_id","spent_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "expenses_user_category_idx" ON "expenses" USING btree ("user_id","category_id");--> statement-breakpoint
CREATE INDEX "expenses_name_trgm_idx" ON "expenses" USING gin (lower("name") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "expenses_recurring_idx" ON "expenses" USING btree ("recurring_id","spent_at") WHERE recurring_id is not null;--> statement-breakpoint
CREATE INDEX "recurring_expenses_user_idx" ON "recurring_expenses" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "recurring_expenses_category_idx" ON "recurring_expenses" USING btree ("user_id","category_id");--> statement-breakpoint
CREATE INDEX "recurring_expenses_due_idx" ON "recurring_expenses" USING btree ("day_of_month","last_run_month") WHERE active;