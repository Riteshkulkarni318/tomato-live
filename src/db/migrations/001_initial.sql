CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE actor_role AS ENUM ('customer', 'restaurant', 'rider', 'admin');
CREATE TYPE order_status AS ENUM ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED');
CREATE TYPE payment_status AS ENUM ('PENDING', 'PAID', 'FAILED', 'REFUNDED');
CREATE TYPE offer_status AS ENUM ('PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role actor_role NOT NULL,
  display_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE restaurants (
  id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '',
  lat double precision NOT NULL DEFAULT 0,
  lng double precision NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE riders (
  id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  capacity integer NOT NULL DEFAULT 2 CHECK (capacity > 0),
  load integer NOT NULL DEFAULT 0 CHECK (load >= 0 AND load <= capacity),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES users(id),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id),
  rider_id uuid REFERENCES riders(id),
  status order_status NOT NULL DEFAULT 'PLACED',
  payment_status payment_status NOT NULL DEFAULT 'PENDING',
  total integer NOT NULL CHECK (total > 0),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  restaurant_lat double precision NOT NULL DEFAULT 0,
  restaurant_lng double precision NOT NULL DEFAULT 0,
  delivery_lat double precision NOT NULL DEFAULT 0,
  delivery_lng double precision NOT NULL DEFAULT 0,
  delay_reason text NOT NULL DEFAULT 'PAYMENT_PENDING',
  placed_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  ready_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_customer_idx ON orders(customer_id, created_at DESC);
CREATE INDEX orders_restaurant_idx ON orders(restaurant_id, created_at DESC);
CREATE INDEX orders_rider_idx ON orders(rider_id, created_at DESC);

CREATE TABLE order_events (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id),
  from_status order_status,
  to_status order_status NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_idx ON order_events(order_id, created_at);

CREATE TABLE idempotency_keys (
  customer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key text NOT NULL,
  request_hash text NOT NULL,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, key)
);

CREATE TABLE offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rider_id uuid NOT NULL REFERENCES riders(id),
  status offer_status NOT NULL DEFAULT 'PENDING',
  expires_at timestamptz NOT NULL,
  round integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz
);
CREATE UNIQUE INDEX offers_one_live_per_order ON offers(order_id) WHERE status IN ('PENDING', 'ACCEPTED');
CREATE INDEX offers_rider_idx ON offers(rider_id, status, expires_at);

CREATE TABLE rider_locations (
  rider_id uuid PRIMARY KEY REFERENCES riders(id) ON DELETE CASCADE,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payment_events (
  id text PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  amount integer NOT NULL CHECK (amount > 0),
  event_type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE support_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES users(id),
  order_id uuid REFERENCES orders(id),
  question text NOT NULL,
  answer text,
  source text,
  tools_used jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dispatch_jobs (
  order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'OPEN',
  attempts integer NOT NULL DEFAULT 0,
  last_enqueued_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
