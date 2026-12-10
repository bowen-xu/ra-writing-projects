select id, resource_id, repository_root, worktree_path, revision, state
from agent_git_workspaces
where resource_id = ?1
order by created_at desc, id desc
limit 200;
