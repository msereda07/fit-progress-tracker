// Editable chip list in the style of the hashtag chips of the ITU project's RecipeForm: every chip is its own input
// that grows with its text, X removes it, + adds an empty chip with the cursor in it (and hides while that last chip
// is edited). Leaving a chip cleans it up; an emptied, invalid or duplicate chip disappears.
import { Notice, setIcon } from "obsidian";

export interface TagInputOptions {
	values: readonly string[];
	/** Placeholder of an empty chip and the aria label of its input and buttons, e.g. "host". */
	noun: string;
	/** Cleans a typed entry; undefined rejects it. */
	normalize(input: string): string | undefined;
	onChange(values: string[]): Promise<void>;
}

export function tagInput(container: HTMLElement, options: TagInputOptions): void {
	const list = container.createDiv({ cls: "fit-tracker-tags" });
	const values = [...options.values];
	let editing = -1;
	let rendering = false;

	const save = (): void => {
		const cleaned = values.map((v) => options.normalize(v)).filter((v): v is string => v !== undefined);
		void options.onChange([...new Set(cleaned)]);
	};

	const settle = (): void => {
		if (editing < 0) return;
		const i = editing;
		editing = -1;
		const raw = (values[i] ?? "").trim();
		const clean = options.normalize(raw);
		if (clean === undefined || values.some((v, j) => j !== i && v === clean)) {
			values.splice(i, 1);
			if (clean === undefined && raw !== "") new Notice(`FIT Tracker: "${raw}" is not a valid ${options.noun}`);
		} else {
			values[i] = clean;
		}
	};

	const render = (): void => {
		rendering = true;
		list.empty();
		const inputs = values.map((value, i) => {
			const chip = list.createEl("label", { cls: "fit-tracker-tag" });
			const input = chip.createEl("input", {
				type: "text",
				value,
				placeholder: options.noun,
				attr: { "aria-label": options.noun, spellcheck: "false", autocomplete: "off" },
			});
			const fit = (): void => {
				input.size = input.value.length || options.noun.length;
			};
			fit();
			input.addEventListener("focus", () => {
				editing = i;
			});
			input.addEventListener("input", () => {
				values[i] = input.value;
				fit();
			});
			input.addEventListener("keydown", (event) => {
				if (event.key !== "Enter") return;
				event.preventDefault();
				input.blur();
			});
			input.addEventListener("blur", () => {
				if (rendering) return;
				settle();
				render();
				save();
			});
			const remove = chip.createEl("button", { cls: "fit-tracker-tag-remove", attr: { type: "button", "aria-label": `Remove ${options.noun}` } });
			setIcon(remove, "x");
			// Keeps the focus where it is, so a chip being edited is not cleaned up (and re-rendered) before the click.
			remove.addEventListener("mousedown", (event) => event.preventDefault());
			remove.addEventListener("click", () => {
				values.splice(i, 1);
				if (editing === i) editing = -1;
				else if (editing > i) editing -= 1;
				render();
				save();
			});
			return input;
		});
		const add = list.createEl("button", { cls: "fit-tracker-tag fit-tracker-tag-add", attr: { type: "button", "aria-label": `Add ${options.noun}` } });
		setIcon(add, "plus");
		add.addEventListener("mousedown", (event) => event.preventDefault());
		add.addEventListener("click", () => {
			settle();
			values.push("");
			editing = values.length - 1;
			render();
		});
		rendering = false;
		const focused = editing >= 0 ? inputs[editing] : undefined;
		if (focused !== undefined) {
			focused.focus();
			focused.setSelectionRange(focused.value.length, focused.value.length);
		}
	};

	render();
}
