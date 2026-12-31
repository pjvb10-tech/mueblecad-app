-- Etapa 2: varias cuentas, entrada con Google, historial y agentes por MCP. Solo agrega: el código de la etapa 1 sigue funcionando encima.
alter table usuarios add column google_sub text unique;
alter table usuarios add column google_correo text;
alter table usuarios add column tope_bytes bigint;               -- vacío = el tope por omisión de las cuentas nuevas
alter table usuarios add column suspendido timestamptz;
alter table usuarios add column admin boolean not null default false;
-- hasta ahora solo existía quien instaló la plataforma: conserva su espacio y la administra
update usuarios set admin = true, tope_bytes = 104857600;

-- Estado anterior a cada cambio del contenido o de las notas.
create table versiones (
  proyecto_id uuid not null references proyectos on delete cascade,
  revision integer not null,
  nombre text not null,
  contenido bytea not null,
  catalogo jsonb not null,
  notas jsonb not null,
  motivo text not null default '',         -- qué cambio la dejó atrás
  actualizado timestamptz not null,        -- cuándo se guardó ese estado
  creada timestamptz not null default now(),
  primary key (proyecto_id, revision)
);

-- Entradas con Google a medio camino: se borran al volver o a los 10 minutos.
create table google_flujos (
  hash text primary key,
  datos jsonb not null,
  caduca timestamptz not null
);

create table oauth_clientes (
  id text primary key,                     -- dirección https del documento (CIMD) o identificador propio (DCR)
  nombre text not null,
  redirecciones jsonb not null,
  metodo text not null default 'none',
  secreto_hash text,
  creado timestamptz not null default now(),
  leido timestamptz not null default now()
);

-- Un agente autorizado por un usuario. Revocarla corta todos sus tokens a la vez.
create table conexiones (
  id uuid primary key default gen_random_uuid(),
  usuario_id uuid not null references usuarios on delete cascade,
  cliente_id text not null references oauth_clientes on delete cascade,
  nombre text not null,
  destino text not null,
  permisos text not null,
  recurso text not null,
  rota boolean not null default true,
  creada timestamptz not null default now(),
  ultimo_uso timestamptz,
  revocada timestamptz
);
create index conexiones_usuario on conexiones (usuario_id);
create index conexiones_cliente on conexiones (cliente_id);

create table oauth_codigos (
  hash text primary key,
  conexion_id uuid not null references conexiones on delete cascade,
  redireccion text not null,
  reto text not null,
  caduca timestamptz not null,
  usado timestamptz
);
create index oauth_codigos_conexion on oauth_codigos (conexion_id);

create table oauth_tokens (
  hash text primary key,
  conexion_id uuid not null references conexiones on delete cascade,
  tipo text not null check (tipo in ('acceso', 'refresco')),
  permisos text not null,
  caduca timestamptz not null,
  usado timestamptz                        -- refresco ya canjeado (rotación)
);
create index oauth_tokens_conexion on oauth_tokens (conexion_id);
