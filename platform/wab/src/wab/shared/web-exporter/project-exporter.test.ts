import { generateSiteFromBundle } from "@/wab/shared/__testonly__/site-tests-utils";
import { Bundle } from "@/wab/shared/bundler";
import _bundle from "@/wab/shared/web-exporter/bundles/starter-project-desktop-first.json";
import { jsonToXml } from "@/wab/shared/web-exporter/json-to-xml";
import { buildProjectResource } from "@/wab/shared/web-exporter/project-exporter";

describe("Project Serialization", () => {
  const site = generateSiteFromBundle(_bundle as [string, Bundle][]);

  it("serialize project with all filters enabled", () => {
    const filters = {
      components: true,
      screenBreakpoints: true,
      globalVariants: true,
      tokens: true,
      animations: true,
    };

    // A single serialization covers the project and its imported projects,
    // which list their own resources under importedProjects.
    const project = buildProjectResource(site, undefined, {
      projectId: "testProjectId",
      ...filters,
    });
    expect(jsonToXml(project, true)).toMatchSnapshot();
    expect(project).toMatchSnapshot();
  });

  it("serializes hug widthMode/heightMode on canvases and pageFrames without altering unset frames", () => {
    const cloned = generateSiteFromBundle(_bundle as [string, Bundle][]);
    const pageArena = cloned.pageArenas[0];
    const pageFrame = pageArena.matrix.rows[0].cols[0].frame;
    pageFrame.widthMode = "hug";
    pageFrame.heightMode = "hug";

    const project = buildProjectResource(cloned, undefined, {
      projectId: "testProjectId",
    });
    const exported = project.pageFrames?.find((f) => f.frameUuid === pageFrame.uuid);
    expect(exported?.widthMode).toBe("hug");
    expect(exported?.heightMode).toBe("hug");
    const other = project.pageFrames?.find((f) => f.frameUuid !== pageFrame.uuid);
    expect(other).toBeDefined();
    expect("widthMode" in (other ?? {})).toBe(false);
    expect("heightMode" in (other ?? {})).toBe(false);
  });
});
