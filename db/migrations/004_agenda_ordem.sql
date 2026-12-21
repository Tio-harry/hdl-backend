CREATE TABLE agenda_ordem (
  usuario_id text NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  ano integer NOT NULL CHECK (ano BETWEEN 1000 AND 9999),
  ids text[] NOT NULL,
  PRIMARY KEY (usuario_id, ano)
);
