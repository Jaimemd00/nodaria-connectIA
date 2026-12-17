-- Bandeja de la tienda: la propia web de cada tienda puede leer y contestar las conversaciones de SU agente
-- con una clave que solo sirve para eso (se guarda solo su huella), y recibir un aviso firmado cuando una
-- clienta pide hablar con una persona o escribe en una conversación que ya atiende una persona.
ALTER TABLE shop_agents ADD COLUMN IF NOT EXISTS inbox_token_hash text UNIQUE;
ALTER TABLE shop_agents ADD COLUMN IF NOT EXISTS inbox_token_hint text;
ALTER TABLE shop_agents ADD COLUMN IF NOT EXISTS notify_url text;
