# Studyspace style guide

Rules for everything shown on the site. Read this before changing the interface. When existing code disagrees with this guide, follow the guide.

## Never

- **NEVER use `confirm` or `warn` on the site.** That covers `window.confirm`, `window.alert`, `window.prompt`, and `console.warn`. Use `DeleteDialog` for deletions and an inline error for failures. `npm run lint` rejects browser dialogs and `console` calls.
- Never add explanatory text: no page subtitles, tips, or sentences describing how a feature works.
- Never write "(optional)". Mark required fields instead.
- Never add small decorative labels above headings, such as "YOUR STUDYSPACE".

## Text

- The interface is in English. Use short, concrete words.
- A page or dialog has a title, labels, and buttons. Text beyond that must be data, a status, or an error.
- Buttons say what they do: "Add hours", "Save changes", "Delete". Not "OK" or "Submit".
- Empty states are a few words: "No notes yet".
- Errors say what went wrong, in one sentence.

## Forms

- One value is one field. Never split a duration, date, or name into parts the user has to tab between.
- Accept what people naturally type and tidy it afterwards. Durations use `parseDuration`: `6:30`, `6-30`, `6/30`, `6h30`, `6.5`, and `90m` all work. Grades use `parseGrade`, out of 20: `14.5`, `14,5`, `29/40`, and `72%` all work.
- Before adding a control, count the clicks and keystrokes for the most common use and remove every one that is not needed.
- Put the required icon (`<Icon name="required" size={11} />` inside `.required-label`) next to every required field in new or changed forms.
- Fill in the obvious default, such as today or the current time. Optional fields start empty, even when the list behind the form is filtered.
- Ask only for what is essential, and mark as few fields as possible as required.
- To choose from a list that grows, such as courses, let the user type to find it and add a missing one in place (`CourseField`).
- New items get a random color from `randomColor`; `ColorPicker` changes it with a color wheel or an RGB value. No control may keep the browser's default look.
- Editing uses the same form as creating, with every field changeable.
- Show errors inside the form with `.auth-error` and `role="alert"`, and keep what the user typed.

## Dialogs

- Use `.auth-overlay` with `.auth-dialog`, a title, and a close button named "Close".
- Ask before deleting with `DeleteDialog`. Its title names the item. Add one line only when something related is kept or lost.
- Cancel has the initial focus, and Escape or clicking outside cancels.

## Lists

- Show the main information first, then the value, then edit and delete as icon buttons with an `aria-label` and a `title`.
- Filters sit above the list, and totals follow the filters. Show up to three directly in one row; put four or more in a `FilterMenu`, which floats over the list without moving it, stacks the filters in one column, and shows how many are active. Keep them available when the list is empty.
- Related subpages share one sidebar item and switch with large bordered buttons (`.subpage-buttons`), each with its own URL. The title, actions, and tabs must not move when switching; put content that only one subpage has below the tabs.
- Never leave a newly saved item hidden by a filter.

## Buttons

Page-level actions are always one of these types, never bare text. Use these classes on every page instead of making new button styles.

| Type | Use | Example | Look | Class |
|---|---|---|---|---|
| Primary | The main action of the page, one per page | "Add goal", "Add hours" | `#bda7f5` background, `#211b32` text, `#d0c0ff` background on hover | `.add-shortcut-button` |
| Secondary | Other actions of the page | "Topics" | `#1b1b24` background, `#bda7f5` border and text | `.secondary-button` |
| Subpage | Switching between subpages | "Entries", "Goals" | `#1b1b24` background, `#34353f` border, `#c6c4cf` text; the open one has `#29243d` background, `#9c83e7` border, `#d3c4ff` text | `.subpage-buttons button` |

- Every button that opens a dropdown, such as **Filters**, has an arrow at the end that points down when closed and rotates up when open (`.dropdown-button` with the `chevron` icon and `aria-expanded`).
- All three are 42px high and share one row: subpage buttons on the left, then secondary and primary on the right, with primary last.

## Look

- Purple is the only accent for buttons and navigation. The other colors are for course and calendar labels, completed, and errors.
- Dark theme only. Reuse the classes in `frontend/src/App.css` before adding new ones.

| Use | Value |
|---|---|
| Accent text and icons | `#bda9f4`, `#d3c4ff` |
| Main text | `#e8e5ef`, `#f1eff7` for headings |
| Secondary text | `#9294a1` |
| Input | `#121319` background, `#34353f` border, `#9c83e7` border on focus |
| Error or destructive | `#3a2028` background, `#693340` border, `#f0c2c8` text |
| Required icon | `#f2a6a0` |

- Text is 11–13px, inputs and buttons 12px. Corners are 6–9px, and 15px on dialogs.
- Every page must work at 320px wide with nothing past the edge, including long names.
- Keep keyboard focus visible, and give every icon-only button a name.
