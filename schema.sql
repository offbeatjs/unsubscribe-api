CREATE TABLE IF NOT EXISTS unsubscribe_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug_hash char(64) NOT NULL UNIQUE,
  user_data jsonb NOT NULL,
  consent boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS unsubscribe_links_user_data_gin_idx
  ON unsubscribe_links USING GIN (user_data jsonb_path_ops);
