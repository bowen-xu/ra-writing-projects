select f.relative_path from manuscript_files f join manuscripts m on m.id=f.manuscript_id where m.id=?1 and m.status='active' and f.relative_path=?2 and f.file_kind in ('tex','bib','style')
