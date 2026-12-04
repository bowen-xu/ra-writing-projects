insert into manuscript_files
            (manuscript_id, relative_path, file_kind, byte_size, sha256, modified_at)
        select ?1,
               json_extract(entry.value, '$.relativePath'),
               json_extract(entry.value, '$.kind'),
               json_extract(entry.value, '$.byteSize'),
               json_extract(entry.value, '$.sha256'),
               strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          from json_each(?2) as entry
        where true
        on conflict(manuscript_id, relative_path) do update set
            file_kind = excluded.file_kind,
            byte_size = excluded.byte_size,
            sha256 = excluded.sha256,
            modified_at = excluded.modified_at
