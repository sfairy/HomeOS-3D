from __future__ import annotations

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from homeos.backend.src.domains.studio3d import scene_cleanup
from homeos.backend.src.platform.core.db.models import ProjectDraft, StudioDraft


def test_scene_reference_index_reuses_unchanged_drafts() -> None:
    engine = create_engine("sqlite://")
    ProjectDraft.__table__.create(engine)
    StudioDraft.__table__.create(engine)
    with Session(engine) as session:
        session.execute(
            ProjectDraft.__table__.insert(),
            [
                {
                    "project_id": "p1",
                    "schema_version": 1,
                    "revision": 1,
                    "document_json": '{"sceneId":"scene-1"}',
                    "updated_by": "u1",
                },
                {
                    "project_id": "p2",
                    "schema_version": 1,
                    "revision": 1,
                    "document_json": '{"items":[{"sceneId":"scene-2"}]}',
                    "updated_by": "u1",
                },
            ],
        )
        session.commit()
        scene_cleanup._invalidate_scene_ref_cache(session)
        refs = scene_cleanup.collect_referenced_scene_ids(session)
        assert refs == {"scene-1", "scene-2"}

        # 同一 revision 下即使底层文档被直接改动，也应走缓存而不是重新解析。
        session.execute(
            ProjectDraft.__table__.update().where(ProjectDraft.project_id == "p1").values(document_json='{"sceneId":"scene-9"}')
        )
        session.commit()
        assert scene_cleanup.collect_referenced_scene_ids(session) == {"scene-1", "scene-2"}

        # revision 递增后只重新解析该草稿。
        session.execute(
            ProjectDraft.__table__.update().where(ProjectDraft.project_id == "p1").values(revision=2)
        )
        session.commit()
        assert scene_cleanup.collect_referenced_scene_ids(session) == {"scene-9", "scene-2"}
