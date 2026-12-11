CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"server_id" uuid,
	"key" text NOT NULL,
	"level" text NOT NULL,
	"title" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"go" jsonb,
	"opened" bigint NOT NULL,
	"closed" bigint,
	"sent" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"server_id" uuid,
	"server" text,
	"ts" bigint NOT NULL,
	"user" text,
	"role" text,
	"t" text NOT NULL,
	"data" jsonb,
	"hash" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cursors" (
	"server_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"after" bigint NOT NULL,
	"reset" text,
	CONSTRAINT "cursors_server_id_stream_pk" PRIMARY KEY("server_id","stream")
);
--> statement-breakpoint
CREATE TABLE "disk" (
	"server_id" uuid NOT NULL,
	"mount" text NOT NULL,
	"ts" bigint NOT NULL,
	"used_kb" bigint,
	"total_kb" bigint,
	"inodes_used" bigint,
	"inodes" bigint,
	CONSTRAINT "disk_server_id_mount_ts_pk" PRIMARY KEY("server_id","mount","ts")
);
--> statement-breakpoint
CREATE TABLE "disk_1d" (
	"server_id" uuid NOT NULL,
	"mount" text NOT NULL,
	"ts" bigint NOT NULL,
	"used_kb" bigint,
	"total_kb" bigint,
	"inodes_used" bigint,
	"inodes" bigint,
	CONSTRAINT "disk_1d_server_id_mount_ts_pk" PRIMARY KEY("server_id","mount","ts")
);
--> statement-breakpoint
CREATE TABLE "disk_1h" (
	"server_id" uuid NOT NULL,
	"mount" text NOT NULL,
	"ts" bigint NOT NULL,
	"used_kb" bigint,
	"total_kb" bigint,
	"inodes_used" bigint,
	"inodes" bigint,
	CONSTRAINT "disk_1h_server_id_mount_ts_pk" PRIMARY KEY("server_id","mount","ts")
);
--> statement-breakpoint
CREATE TABLE "disk_5m" (
	"server_id" uuid NOT NULL,
	"mount" text NOT NULL,
	"ts" bigint NOT NULL,
	"used_kb" bigint,
	"total_kb" bigint,
	"inodes_used" bigint,
	"inodes" bigint,
	CONSTRAINT "disk_5m_server_id_mount_ts_pk" PRIMARY KEY("server_id","mount","ts")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"server_id" uuid NOT NULL,
	"agent_id" bigint NOT NULL,
	"ts" bigint NOT NULL,
	"svc" text NOT NULL,
	"event" text NOT NULL,
	"detail" jsonb,
	CONSTRAINT "events_server_id_agent_id_pk" PRIMARY KEY("server_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "folders" (
	"server_id" uuid NOT NULL,
	"day" text NOT NULL,
	"ts" bigint NOT NULL,
	"path" text NOT NULL,
	"kb" bigint,
	CONSTRAINT "folders_server_id_path_day_pk" PRIMARY KEY("server_id","path","day")
);
--> statement-breakpoint
CREATE TABLE "req_1d" (
	"server_id" uuid NOT NULL,
	"host" text NOT NULL,
	"route" text NOT NULL,
	"ts" bigint NOT NULL,
	"n" integer,
	"s2" integer,
	"s3" integer,
	"s4" integer,
	"s5" integer,
	"bytes" bigint,
	"rt_ms" bigint,
	"rt_max" integer,
	"rt_n" integer,
	CONSTRAINT "req_1d_server_id_host_route_ts_pk" PRIMARY KEY("server_id","host","route","ts")
);
--> statement-breakpoint
CREATE TABLE "req_1h" (
	"server_id" uuid NOT NULL,
	"host" text NOT NULL,
	"route" text NOT NULL,
	"ts" bigint NOT NULL,
	"n" integer,
	"s2" integer,
	"s3" integer,
	"s4" integer,
	"s5" integer,
	"bytes" bigint,
	"rt_ms" bigint,
	"rt_max" integer,
	"rt_n" integer,
	CONSTRAINT "req_1h_server_id_host_route_ts_pk" PRIMARY KEY("server_id","host","route","ts")
);
--> statement-breakpoint
CREATE TABLE "req_1m" (
	"server_id" uuid NOT NULL,
	"host" text NOT NULL,
	"route" text NOT NULL,
	"ts" bigint NOT NULL,
	"n" integer,
	"s2" integer,
	"s3" integer,
	"s4" integer,
	"s5" integer,
	"bytes" bigint,
	"rt_ms" bigint,
	"rt_max" integer,
	"rt_n" integer,
	CONSTRAINT "req_1m_server_id_host_route_ts_pk" PRIMARY KEY("server_id","host","route","ts")
);
--> statement-breakpoint
CREATE TABLE "req_seen" (
	"server_id" uuid NOT NULL,
	"host" text NOT NULL,
	"route" text NOT NULL,
	"first" bigint,
	"last" bigint,
	"ok_last" bigint,
	"n" bigint,
	CONSTRAINT "req_seen_server_id_host_route_pk" PRIMARY KEY("server_id","host","route")
);
--> statement-breakpoint
CREATE TABLE "samples" (
	"server_id" uuid NOT NULL,
	"svc" text NOT NULL,
	"ts" bigint NOT NULL,
	"ram_kb" bigint,
	"ram_max_kb" bigint,
	"cpu" real,
	"restarts" integer,
	CONSTRAINT "samples_server_id_svc_ts_pk" PRIMARY KEY("server_id","svc","ts")
);
--> statement-breakpoint
CREATE TABLE "samples_1d" (
	"server_id" uuid NOT NULL,
	"svc" text NOT NULL,
	"ts" bigint NOT NULL,
	"ram_kb" bigint,
	"ram_max_kb" bigint,
	"cpu" real,
	"restarts" integer,
	"cpu_max" real,
	CONSTRAINT "samples_1d_server_id_svc_ts_pk" PRIMARY KEY("server_id","svc","ts")
);
--> statement-breakpoint
CREATE TABLE "samples_1h" (
	"server_id" uuid NOT NULL,
	"svc" text NOT NULL,
	"ts" bigint NOT NULL,
	"ram_kb" bigint,
	"ram_max_kb" bigint,
	"cpu" real,
	"restarts" integer,
	"cpu_max" real,
	CONSTRAINT "samples_1h_server_id_svc_ts_pk" PRIMARY KEY("server_id","svc","ts")
);
--> statement-breakpoint
CREATE TABLE "samples_5m" (
	"server_id" uuid NOT NULL,
	"svc" text NOT NULL,
	"ts" bigint NOT NULL,
	"ram_kb" bigint,
	"ram_max_kb" bigint,
	"cpu" real,
	"restarts" integer,
	CONSTRAINT "samples_5m_server_id_svc_ts_pk" PRIMARY KEY("server_id","svc","ts")
);
--> statement-breakpoint
CREATE TABLE "servers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"key_hash" text NOT NULL,
	"created" bigint NOT NULL,
	"created_by" text,
	"last_seen" bigint,
	"agent_version" text,
	"info" jsonb,
	"state" jsonb,
	"tz_offset_min" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "servers_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"created" bigint NOT NULL,
	"used" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"k" text PRIMARY KEY NOT NULL,
	"v" jsonb
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"role" text DEFAULT 'viewer' NOT NULL,
	"salt" text NOT NULL,
	"hash" text NOT NULL,
	"created" bigint NOT NULL,
	CONSTRAINT "users_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit" ADD CONSTRAINT "audit_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cursors" ADD CONSTRAINT "cursors_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disk" ADD CONSTRAINT "disk_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disk_1d" ADD CONSTRAINT "disk_1d_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disk_1h" ADD CONSTRAINT "disk_1h_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disk_5m" ADD CONSTRAINT "disk_5m_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "req_1d" ADD CONSTRAINT "req_1d_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "req_1h" ADD CONSTRAINT "req_1h_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "req_1m" ADD CONSTRAINT "req_1m_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "req_seen" ADD CONSTRAINT "req_seen_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "samples" ADD CONSTRAINT "samples_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "samples_1d" ADD CONSTRAINT "samples_1d_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "samples_1h" ADD CONSTRAINT "samples_1h_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "samples_5m" ADD CONSTRAINT "samples_5m_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_open" ON "alerts" USING btree ("server_id","key") WHERE "alerts"."closed" IS NULL;--> statement-breakpoint
CREATE INDEX "alerts_opened" ON "alerts" USING btree ("opened");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_line" ON "audit" USING btree ("server_id","hash");--> statement-breakpoint
CREATE INDEX "audit_ts" ON "audit" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "disk_ts" ON "disk" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "disk_1d_ts" ON "disk_1d" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "disk_1h_ts" ON "disk_1h" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "disk_5m_ts" ON "disk_5m" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "events_ts" ON "events" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "folders_day" ON "folders" USING btree ("server_id","day");--> statement-breakpoint
CREATE INDEX "req_1d_ts" ON "req_1d" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "req_1h_ts" ON "req_1h" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "req_1m_ts" ON "req_1m" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "samples_ts" ON "samples" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "samples_1d_ts" ON "samples_1d" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "samples_1h_ts" ON "samples_1h" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "samples_5m_ts" ON "samples_5m" USING btree ("server_id","ts");--> statement-breakpoint
CREATE INDEX "sessions_user" ON "sessions" USING btree ("user_id");