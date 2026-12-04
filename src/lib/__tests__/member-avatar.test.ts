import { buildMemberAvatarUrl } from "../member-avatar";

describe("buildMemberAvatarUrl", () => {
  it("builds a local initials image without sending member data to a third party", () => {
    const avatar = buildMemberAvatarUrl("Jane Doe");

    expect(avatar).toMatch(/^data:image\/svg\+xml;charset=UTF-8,/);
    expect(avatar).not.toContain("jane");
    expect(avatar).not.toContain("dicebear");
    expect(decodeURIComponent(avatar.split(",", 2)[1])).toContain(">JD</text>");
  });

  it("escapes initials as SVG text", () => {
    const avatar = buildMemberAvatarUrl("<script>alert</script>");
    const svg = decodeURIComponent(avatar.split(",", 2)[1]);

    expect(avatar).not.toContain("<script>");
    expect(svg).toContain("&lt;S");
  });
});
