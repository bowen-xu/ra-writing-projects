select c.id, c.title, c.source_label, c.updated_at, c.status, c.manuscript_id, c.relative_path,
       coalesce(b.search_text, ''), c.metadata_text, coalesce(b.folded_text, ''), c.updated_ms,
       hex(c.title_key), hex(c.source_key)
from writing_note_catalog c
left join writing_note_catalog_body b on b.manuscript_id = c.manuscript_id and b.relative_path = c.relative_path
where c.state = 'ready' and c.status = ?1
order by c.id
