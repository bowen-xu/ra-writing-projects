select m.id, f.relative_path, m.title
         from manuscripts m join manuscript_files f on f.manuscript_id=m.id
         where m.status='active' and f.file_kind in ('tex','bib','style')
           and instr(lower(m.title||' '||f.relative_path),lower(?1))>0
         order by m.updated_at desc,f.relative_path limit 60
