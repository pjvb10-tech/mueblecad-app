-- Proyectos que alguien recibió por un enlace y agregó a su cuenta. Los enlaces que ya existían quedan en «Solo ver».
alter table enlaces add column copia boolean not null default false;

create table compartidos (
  usuario_id uuid not null references usuarios on delete cascade,
  enlace_id uuid not null references enlaces on delete cascade,
  creado timestamptz not null default now(),
  primary key (usuario_id, enlace_id)
);
create index compartidos_enlace on compartidos (enlace_id);
