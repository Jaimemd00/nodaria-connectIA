-- Avisos intermitentes: si algo falla, se recupera y vuelve a fallar en poco tiempo, se reabre la misma
-- incidencia sin volver a avisar. episode_at = cuándo empezó el episodio actual de la incidencia.
ALTER TABLE incidents ADD COLUMN episode_at timestamptz NOT NULL DEFAULT now();
