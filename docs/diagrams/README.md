# Diagrams

Hand-drawn style diagrams made with [Excalidraw](https://excalidraw.com). The `.png` files
are what the docs show; the `.excalidraw` files are the editable sources.

| File | What it is |
|---|---|
| `security-hardening.png` / `.excalidraw` | What every request passes through after the security hardening |
| `koda-security-components.excalidrawlib` | The shapes those diagrams are built from |
| `koda-security-components.png` | Preview of that library |

## Editing or adding a diagram

1. Open <https://excalidraw.com>.
2. Open the library panel, choose **Open**, and load `koda-security-components.excalidrawlib`.
3. Open the `.excalidraw` file you want to change, or start a new one, and drag shapes in
   from the library.
4. Export as PNG (white background, 2x) next to the source file.

Please keep to the library so all diagrams mean the same thing by the same shape:

- **Green box**: a caller or host that is trusted or approved.
- **Red box**: a caller that must not get in.
- **Blue box with a thick border**: a check that was added; the small number is the finding it answers.
- **Grey box**: a part of Koda that already existed. **Purple**: where data is stored.
- **Yellow oval**: a stored secret.
- **Green arrow**: goes through. **Red dashed arrow with a bar**: stopped.
  **Orange dashed arrow**: only after the user confirms.
