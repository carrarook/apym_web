import { translateSidebarLabel } from "@/lib/sidebar-navigation";

describe("translateSidebarLabel", () => {
  it("preserves static labels that are already localized", () => {
    const translate = jest.fn((key: string) => `translated:${key}`);

    expect(translateSidebarLabel("Alunos", { Members: "members" }, translate)).toBe("Alunos");
    expect(translate).not.toHaveBeenCalled();
  });

  it("translates known English navigation labels", () => {
    expect(translateSidebarLabel("Members", { Members: "members" }, (key) => `items.${key}`))
      .toBe("items.members");
  });
});
