// A thin wrapper over libghostty-vt for the browser.
//
// JS gives it Rex's terminal stream: first a Ghostty snapshot (rv_restore),
// then the live VT bytes (rv_write). rv_render flattens the visible screen
// into one u32 buffer, laid out as described in web/src/vt.ts.

#include <ghostty/vt.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

void *ghostty_wasm_alloc(size_t len);
void ghostty_wasm_free(void *ptr, size_t len);

#define EXPORT __attribute__((visibility("default"), used))

#define HEADER_WORDS 16
#define CELL_WORDS 4
#define TEXT_POOL_FLAG 0x80000000u
#define HAS_COLOR 0x01000000u
// attrs bits 20-31: 1 + the cell's index in the frame's OSC 8 link table.
#define LINK_SHIFT 20
#define MAX_LINKS 4095u

typedef struct {
  GhosttyTerminal term;
  GhosttyRenderState rs;
  GhosttyRenderStateRowIterator rows;
  GhosttyRenderStateRowCells cells;
  uint32_t *buf;
  size_t cap; // in words
  uint8_t *fmt; // last rv_format_vt output
  size_t fmt_len;
  uint8_t *clip; // last clipboard write, until rv_take_clipboard takes it
  size_t clip_len;
  bool clip_pending;
  uint32_t last_bg;
  uint32_t last_fg;
  bool has_last_colors;
  uint32_t links[MAX_LINKS]; // pool offsets of this frame's URIs
  uint32_t link_count;
} RV;

static uint32_t rgb(GhosttyColorRgb c) {
  return ((uint32_t)c.r << 16) | ((uint32_t)c.g << 8) | (uint32_t)c.b;
}

static GhosttyColorRgb rgb_from_u32(uint32_t v) {
  return (GhosttyColorRgb){
    .r = (uint8_t)((v >> 16) & 0xff),
    .g = (uint8_t)((v >> 8) & 0xff),
    .b = (uint8_t)(v & 0xff),
  };
}

static bool ensure_cap(RV *rv, size_t words, size_t used_words) {
  if (words <= rv->cap) return true;
  size_t max_words = SIZE_MAX / sizeof(uint32_t);
  if (words > max_words) return false;
  size_t cap = rv->cap ? rv->cap : 4096;
  while (cap < words) {
    if (cap > max_words / 2) {
      cap = words;
      break;
    }
    cap *= 2;
  }
  uint32_t *buf = ghostty_wasm_alloc(cap * sizeof(uint32_t));
  if (!buf) return false;
  if (rv->buf) {
    if (used_words) __builtin_memcpy(buf, rv->buf, used_words * sizeof(uint32_t));
    ghostty_wasm_free(rv->buf, rv->cap * sizeof(uint32_t));
  }
  rv->buf = buf;
  rv->cap = cap;
  return true;
}

static void free_clip(RV *rv) {
  if (rv->clip) ghostty_wasm_free(rv->clip, rv->clip_len ? rv->clip_len : 1);
  rv->clip = NULL;
  rv->clip_len = 0;
}

static bool is_plain_text(GhosttyString mime) {
  static const char prefix[] = "text/plain";
  size_t n = sizeof(prefix) - 1;
  if (mime.len < n) return false;
  for (size_t i = 0; i < n; i++)
    if (mime.ptr[i] != (uint8_t)prefix[i]) return false;
  return mime.len == n || mime.ptr[n] == ';';
}

// OSC 52 (and OSC 1337 Copy, OSC 5522) writes to the standard clipboard:
// keep the plain text for JS to pick up with rv_take_clipboard.
static void on_clipboard_write(GhosttyTerminal term, void *userdata, const GhosttyClipboardWrite *write) {
  (void)term;
  RV *rv = userdata;
  GhosttyClipboardWriteReply reply = GHOSTTY_INIT_SIZED(GhosttyClipboardWriteReply);
  reply.result = GHOSTTY_CLIPBOARD_WRITE_RESULT_UNSUPPORTED;
  for (size_t i = 0; write->location == GHOSTTY_CLIPBOARD_LOCATION_STANDARD && i < write->contents_len; i++) {
    if (!is_plain_text(write->contents[i].mime)) continue;
    GhosttyString data = write->contents[i].data;
    uint8_t *copy = ghostty_wasm_alloc(data.len ? data.len : 1);
    if (!copy) {
      reply.result = GHOSTTY_CLIPBOARD_WRITE_RESULT_IO_ERROR;
      break;
    }
    if (data.len) __builtin_memcpy(copy, data.ptr, data.len);
    free_clip(rv);
    rv->clip = copy;
    rv->clip_len = data.len;
    rv->clip_pending = true;
    reply.result = GHOSTTY_CLIPBOARD_WRITE_RESULT_SUCCESS;
    break;
  }
  write->reply(write, &reply);
}

static void install_callbacks(RV *rv) {
  ghostty_terminal_set(rv->term, GHOSTTY_TERMINAL_OPT_USERDATA, rv);
  ghostty_terminal_set(rv->term, GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE, (const void *)on_clipboard_write);
}

EXPORT void rv_free(RV *rv) {
  if (!rv) return;
  if (rv->term) ghostty_terminal_free(rv->term);
  if (rv->cells) ghostty_render_state_row_cells_free(rv->cells);
  if (rv->rows) ghostty_render_state_row_iterator_free(rv->rows);
  if (rv->rs) ghostty_render_state_free(rv->rs);
  if (rv->buf) ghostty_wasm_free(rv->buf, rv->cap * sizeof(uint32_t));
  if (rv->fmt) ghostty_free(NULL, rv->fmt, rv->fmt_len);
  free_clip(rv);
  ghostty_wasm_free(rv, sizeof(RV));
}

EXPORT RV *rv_new(void) {
  RV *rv = ghostty_wasm_alloc(sizeof(RV));
  if (!rv) return NULL;
  *rv = (RV){0};
  if (ghostty_render_state_new(NULL, &rv->rs) != GHOSTTY_SUCCESS ||
      ghostty_render_state_row_iterator_new(NULL, &rv->rows) != GHOSTTY_SUCCESS ||
      ghostty_render_state_row_cells_new(NULL, &rv->cells) != GHOSTTY_SUCCESS) {
    rv_free(rv);
    return NULL;
  }
  return rv;
}

// Try to restore a terminal from the snapshot at the start of `data`.
// Returns GHOSTTY_SUCCESS and sets *consumed to the snapshot's length, or an
// error. GHOSTTY_INVALID_VALUE usually means the snapshot is still incomplete.
EXPORT int rv_restore(RV *rv, const uint8_t *data, size_t len, size_t *consumed) {
  GhosttySnapshotDecoder dec = NULL;
  GhosttyResult r = ghostty_snapshot_decoder_new_buf(NULL, &dec, data, len);
  if (r != GHOSTTY_SUCCESS) return r;
  GhosttyTerminal term = NULL;
  r = ghostty_snapshot_decoder_decode(dec, &term);
  if (r == GHOSTTY_SUCCESS) {
    size_t off = 0;
    ghostty_snapshot_decoder_get(dec, GHOSTTY_SNAPSHOT_DECODER_DATA_SOURCE_OFFSET, &off);
    *consumed = off;
    if (rv->term) ghostty_terminal_free(rv->term);
    rv->term = term;
    install_callbacks(rv);
  }
  ghostty_snapshot_decoder_free(dec);
  return r;
}

// A blank terminal, for tests and for when no snapshot is available.
EXPORT int rv_init_blank(RV *rv, uint16_t cols, uint16_t rows) {
  if (rv->term) ghostty_terminal_free(rv->term);
  rv->term = NULL;
  GhosttyResult r = ghostty_terminal_new(NULL, &rv->term, cols, rows);
  if (r == GHOSTTY_SUCCESS) install_callbacks(rv);
  return r;
}

EXPORT void rv_write(RV *rv, const uint8_t *data, size_t len) {
  if (rv->term) ghostty_terminal_vt_write(rv->term, data, len);
}

EXPORT int rv_has_clipboard(RV *rv) {
  return rv && rv->clip_pending ? 1 : 0;
}

// The text of the latest clipboard write since the last call, or NULL.
// The bytes stay valid until the next clipboard write or rv_free.
EXPORT uint8_t *rv_take_clipboard(RV *rv, size_t *out_len) {
  *out_len = 0;
  if (!rv->clip_pending) return NULL;
  rv->clip_pending = false;
  *out_len = rv->clip_len;
  return rv->clip ? rv->clip : (uint8_t *)"";
}

EXPORT int rv_resize(RV *rv, uint16_t cols, uint16_t rows, uint32_t cw, uint32_t ch) {
  if (!rv->term) return GHOSTTY_INVALID_VALUE;
  return ghostty_terminal_resize(rv->term, cols, rows, cw, ch);
}

// delta > 0 scrolls down (newer), < 0 up (older). 0 jumps to the bottom.
EXPORT void rv_scroll(RV *rv, int32_t delta) {
  if (!rv->term) return;
  GhosttyTerminalScrollViewport sv = {0};
  if (delta == 0) {
    sv.tag = GHOSTTY_TERMINAL_SCROLL_VIEWPORT_BOTTOM;
  } else {
    sv.tag = GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA;
    sv.value.delta = delta;
  }
  ghostty_terminal_scroll_viewport(rv->term, sv);
}

// How many rows the viewport can scroll up from the bottom.
EXPORT uint32_t rv_scrollback_rows(RV *rv) {
  if (!rv->term) return 0;
  GhosttyTerminalScrollbar sb = {0};
  if (ghostty_terminal_get(rv->term, GHOSTTY_TERMINAL_DATA_SCROLLBAR, &sb) != GHOSTTY_SUCCESS) return 0;
  return sb.total > sb.len ? (uint32_t)(sb.total - sb.len) : 0;
}

// Returns a terminal mode's value (1/0), or -1 when unknown.
EXPORT int rv_mode(RV *rv, uint16_t mode, bool ansi) {
  if (!rv->term) return -1;
  GhosttyTerminalModeConfig q = {.mode = ghostty_mode_new(mode, ansi), .value = false};
  if (ghostty_terminal_get(rv->term, GHOSTTY_TERMINAL_DATA_MODE, &q) != GHOSTTY_SUCCESS) return -1;
  return q.value ? 1 : 0;
}

// Writes the OSC 8 URI of the viewport cell at (x, y) to the pool as
// [byte length, bytes packed little-endian], sharing an entry with an
// identical URI. Returns 1 + its index in rv->links, or 0 for none.
static uint32_t link_index(RV *rv, uint16_t x, uint32_t y, size_t *pool) {
  GhosttyPoint point = {.tag = GHOSTTY_POINT_TAG_VIEWPORT, .value = {.coordinate = {.x = x, .y = y}}};
  GhosttyGridRef ref = {0};
  if (ghostty_terminal_grid_ref(rv->term, point, &ref) != GHOSTTY_SUCCESS) return 0;
  size_t len = 0;
  if (ghostty_grid_ref_hyperlink_uri(&ref, NULL, 0, &len) != GHOSTTY_OUT_OF_SPACE || len == 0) return 0;
  size_t words = 1 + (len + 3) / 4;
  if (!ensure_cap(rv, *pool + words, *pool)) return 0;
  uint32_t *entry = rv->buf + *pool;
  entry[words - 1] = 0;
  uint8_t *bytes = (uint8_t *)(entry + 1);
  if (ghostty_grid_ref_hyperlink_uri(&ref, bytes, len, &len) != GHOSTTY_SUCCESS) return 0;
  entry[0] = (uint32_t)len;
  for (uint32_t i = 0; i < rv->link_count; i++) {
    const uint32_t *seen = rv->buf + rv->links[i];
    if (seen[0] == len && __builtin_memcmp(seen + 1, bytes, len) == 0) return i + 1;
  }
  if (rv->link_count >= MAX_LINKS) return 0;
  rv->links[rv->link_count++] = (uint32_t)*pool;
  *pool += words;
  return rv->link_count;
}

static void emit_viewport_rows(
  RV *rv,
  uint16_t cols,
  uint16_t rows,
  uint16_t skip_rows,
  uint16_t dst_start_row,
  size_t *pool
) {
  uint32_t cps[32];
  ghostty_render_state_get(rv->rs, GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR, &rv->rows);
  uint16_t src_y = 0;
  uint16_t dst_y = dst_start_row;
  while (src_y < rows && ghostty_render_state_row_iterator_next(rv->rows)) {
    if (src_y < skip_rows) {
      src_y++;
      continue;
    }
    GhosttyRow row = 0;
    bool row_has_link = false;
    if (ghostty_render_state_row_get(rv->rows, GHOSTTY_RENDER_STATE_ROW_DATA_RAW, &row) == GHOSTTY_SUCCESS)
      ghostty_row_get(row, GHOSTTY_ROW_DATA_HYPERLINK, &row_has_link);
    ghostty_render_state_row_get(rv->rows, GHOSTTY_RENDER_STATE_ROW_DATA_CELLS, &rv->cells);
    size_t x = 0;
    while (x < cols && ghostty_render_state_row_cells_next(rv->cells)) {
      uint32_t *c = rv->buf + HEADER_WORDS + ((size_t)dst_y * cols + x) * CELL_WORDS;
      c[0] = c[1] = c[2] = c[3] = 0;

      uint32_t glen = 0;
      ghostty_render_state_row_cells_get(rv->cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_LEN, &glen);
      if (glen > 0) {
        GhosttyCodepointBuffer gb = {.ptr = cps, .cap = 32};
        ghostty_render_state_row_cells_get(rv->cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_BUF, &gb);
        size_t n = gb.len < gb.cap ? gb.len : gb.cap;
        if (n == 1) {
          c[0] = cps[0];
        } else if (n > 1) {
          if (!ensure_cap(rv, *pool + n + 1, *pool)) return;
          c = rv->buf + HEADER_WORDS + ((size_t)dst_y * cols + x) * CELL_WORDS;
          c[0] = TEXT_POOL_FLAG | (uint32_t)*pool;
          rv->buf[(*pool)++] = (uint32_t)n;
          for (size_t i = 0; i < n; i++) rv->buf[(*pool)++] = cps[i];
        }
      }

      GhosttyColorRgb col;
      if (ghostty_render_state_row_cells_get(rv->cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_FG_COLOR, &col) == GHOSTTY_SUCCESS)
        c[1] = rgb(col) | HAS_COLOR;
      if (ghostty_render_state_row_cells_get(rv->cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR, &col) == GHOSTTY_SUCCESS)
        c[2] = rgb(col) | HAS_COLOR;

      uint32_t attrs = 0;
      bool styled = false;
      ghostty_render_state_row_cells_get(rv->cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_HAS_STYLING, &styled);
      if (styled) {
        GhosttyStyle style = {0};
        if (ghostty_render_state_row_cells_get(rv->cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE, &style) == GHOSTTY_SUCCESS) {
          attrs |= (uint32_t)(style.flags & 0xff);
          attrs |= ((uint32_t)GHOSTTY_STYLE_UNDERLINE(style) & 0x7) << 8;
        }
      }
      GhosttyCell raw = 0;
      if (ghostty_render_state_row_cells_get(rv->cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_RAW, &raw) == GHOSTTY_SUCCESS) {
        GhosttyCellWide wide = GHOSTTY_CELL_WIDE_NARROW;
        ghostty_cell_get(raw, GHOSTTY_CELL_DATA_WIDE, &wide);
        attrs |= ((uint32_t)wide & 0x3) << 16;
        bool has_link = false;
        if (row_has_link && ghostty_cell_get(raw, GHOSTTY_CELL_DATA_HAS_HYPERLINK, &has_link) == GHOSTTY_SUCCESS && has_link)
          attrs |= link_index(rv, (uint16_t)x, (uint32_t)src_y, pool) << LINK_SHIFT;
      }
      bool selected = false;
      ghostty_render_state_row_cells_get(rv->cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_SELECTED, &selected);
      if (selected) attrs |= 1u << 18;
      rv->buf[HEADER_WORDS + ((size_t)dst_y * cols + x) * CELL_WORDS + 3] = attrs;
      x++;
    }
    // Bit 19 on the row's last cell: the row soft-wraps into the next one.
    bool wrap = false;
    if (cols > 0 && row && ghostty_row_get(row, GHOSTTY_ROW_DATA_WRAP, &wrap) == GHOSTTY_SUCCESS && wrap) {
      rv->buf[HEADER_WORDS + ((size_t)dst_y * cols + cols - 1) * CELL_WORDS + 3] |= 1u << 19;
    }
    src_y++;
    dst_y++;
  }
}

EXPORT uint32_t *rv_render_with_tail(RV *rv, uint16_t max_tail_rows) {
  if (!rv->term) return NULL;
  if (ghostty_render_state_update(rv->rs, rv->term) != GHOSTTY_SUCCESS) return NULL;

  uint16_t cols = 0, rows = 0;
  ghostty_render_state_get(rv->rs, GHOSTTY_RENDER_STATE_DATA_COLS, &cols);
  ghostty_render_state_get(rv->rs, GHOSTTY_RENDER_STATE_DATA_ROWS, &rows);

  uint16_t tail = 0;
  if (max_tail_rows > 0 && rows > 0) {
    GhosttyTerminalScrollbar sb = {0};
    if (ghostty_terminal_get(rv->term, GHOSTTY_TERMINAL_DATA_SCROLLBAR, &sb) == GHOSTTY_SUCCESS &&
        sb.total > sb.offset + sb.len) {
      size_t below = sb.total - (sb.offset + sb.len);
      size_t limit = max_tail_rows < rows ? max_tail_rows : rows;
      tail = (uint16_t)(below < limit ? below : limit);
    }
  }

  uint16_t total_rows = (uint16_t)(rows + tail);
  size_t ncells = (size_t)cols * total_rows;
  if (!ensure_cap(rv, HEADER_WORDS + ncells * CELL_WORDS + 1024, 0)) return NULL;

  GhosttyRenderStateColors colors = GHOSTTY_INIT_SIZED(GhosttyRenderStateColors);
  ghostty_render_state_get(rv->rs, GHOSTTY_RENDER_STATE_DATA_COLORS, &colors);
  GhosttyRenderStateCursor cursor = GHOSTTY_INIT_SIZED(GhosttyRenderStateCursor);
  ghostty_render_state_get(rv->rs, GHOSTTY_RENDER_STATE_DATA_CURSOR, &cursor);
  bool viewport_active = true;
  ghostty_terminal_get(rv->term, GHOSTTY_TERMINAL_DATA_VIEWPORT_ACTIVE, &viewport_active);

  uint32_t *h = rv->buf;
  h[0] = cols;
  h[1] = total_rows;
  h[2] = (cursor.visible && cursor.viewport_has_value ? 1u : 0u) |
         (cursor.blinking ? 2u : 0u) | (cursor.wide_tail ? 4u : 0u) |
         (cursor.password_input ? 8u : 0u);
  h[3] = cursor.viewport_x;
  h[4] = cursor.viewport_y;
  h[5] = (uint32_t)cursor.visual_style;
  h[6] = rgb(colors.background);
  h[7] = rgb(colors.foreground);
  h[8] = rgb(colors.cursor) | (colors.cursor_has_value ? HAS_COLOR : 0);
  h[10] = viewport_active ? 1u : 0u;
  h[11] = h[12] = h[13] = h[14] = h[15] = 0;
  rv->last_bg = h[6];
  rv->last_fg = h[7];
  rv->has_last_colors = true;

  size_t pool = HEADER_WORDS + ncells * CELL_WORDS; // next free word
  rv->link_count = 0;

  emit_viewport_rows(rv, cols, rows, 0, 0, &pool);

  if (tail > 0) {
    rv_scroll(rv, (int32_t)tail);
    if (ghostty_render_state_update(rv->rs, rv->term) == GHOSTTY_SUCCESS) {
      emit_viewport_rows(rv, cols, rows, (uint16_t)(rows - tail), rows, &pool);
    }
    rv_scroll(rv, -(int32_t)tail);
  }

  // The link table: h[11] is its pool offset, h[12] its length, and each
  // entry the pool offset of a URI.
  if (rv->link_count > 0 && ensure_cap(rv, pool + rv->link_count, pool)) {
    rv->buf[11] = (uint32_t)pool;
    rv->buf[12] = rv->link_count;
    for (uint32_t i = 0; i < rv->link_count; i++) rv->buf[pool++] = rv->links[i];
  }
  h = rv->buf;
  h[9] = (uint32_t)(pool - (HEADER_WORDS + ncells * CELL_WORDS));
  ghostty_render_state_clean(rv->rs);
  return rv->buf;
}

EXPORT uint32_t *rv_render(RV *rv) {
  return rv_render_with_tail(rv, 0);
}

// The active screen and its scrollback as VT sequences (text and styles),
// with soft-wrapped rows joined into one line. Writing it into a terminal of
// another width reflows it there. The bytes stay valid until the next call.
EXPORT uint8_t *rv_format_vt(RV *rv, size_t *out_len) {
  *out_len = 0;
  if (!rv->term) return NULL;
  if (rv->fmt) ghostty_free(NULL, rv->fmt, rv->fmt_len);
  rv->fmt = NULL;
  rv->fmt_len = 0;
  GhosttyFormatter f = NULL;
  if (ghostty_formatter_terminal_new(NULL, &f, rv->term) != GHOSTTY_SUCCESS) return NULL;
  GhosttyFormatterFormat emit = GHOSTTY_FORMATTER_FORMAT_VT;
  bool unwrap = true;
  GhosttyFormatterExtras extras = GHOSTTY_FORMATTER_EXTRA_PALETTE;
  ghostty_formatter_set(f, GHOSTTY_FORMATTER_OPT_EMIT, &emit);
  ghostty_formatter_set(f, GHOSTTY_FORMATTER_OPT_UNWRAP, &unwrap);
  ghostty_formatter_set(f, GHOSTTY_FORMATTER_OPT_EXTRAS, &extras);
  uint8_t *ptr = NULL;
  size_t len = 0;
  GhosttyResult r = ghostty_formatter_format_alloc(f, NULL, &ptr, &len);
  ghostty_formatter_free(f);
  if (r != GHOSTTY_SUCCESS) return NULL;
  rv->fmt = ptr;
  rv->fmt_len = len;
  *out_len = len;
  return ptr;
}

static void set_opt_color(GhosttyTerminal term, GhosttyTerminalOption opt, uint32_t val) {
  if (val & HAS_COLOR) {
    GhosttyColorRgb c = rgb_from_u32(val);
    ghostty_terminal_set(term, opt, &c);
  } else {
    ghostty_terminal_set(term, opt, NULL);
  }
}

EXPORT int rv_set_theme(RV *rv, uint32_t fg, uint32_t bg, uint32_t cursor, const uint32_t *palette, uint32_t palette_len) {
  if (!rv || !rv->term) return GHOSTTY_INVALID_VALUE;
  set_opt_color(rv->term, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND, fg);
  set_opt_color(rv->term, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, bg);
  set_opt_color(rv->term, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, cursor);
  if (!palette || palette_len == 0) {
    ghostty_terminal_set(rv->term, GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, NULL);
  } else {
    GhosttyColorRgb pal[256];
    ghostty_color_palette_default(pal);
    for (uint32_t i = 0; i < palette_len; i++) {
      uint32_t idx = palette[i * 2];
      if (idx < 256) pal[idx] = rgb_from_u32(palette[i * 2 + 1]);
    }
    ghostty_terminal_set(rv->term, GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, pal);
  }
  rv->has_last_colors = false;
  return GHOSTTY_SUCCESS;
}

EXPORT int rv_colors(RV *rv, uint32_t *out) {
  if (!rv || !rv->term || !out) return 0;
  GhosttyColorRgb bg, fg;
  if (ghostty_terminal_get(rv->term, GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND, &bg) == GHOSTTY_SUCCESS &&
      ghostty_terminal_get(rv->term, GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND, &fg) == GHOSTTY_SUCCESS) {
    out[0] = rgb(bg);
    out[1] = rgb(fg);
    return 1;
  }
  if (rv->has_last_colors) {
    out[0] = rv->last_bg;
    out[1] = rv->last_fg;
    return 1;
  }
  return 0;
}

EXPORT int rv_has_default_colors(RV *rv) {
  if (!rv || !rv->term) return 0;
  GhosttyColorRgb c;
  if (ghostty_terminal_get(rv->term, GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND_DEFAULT, &c) == GHOSTTY_SUCCESS ||
      ghostty_terminal_get(rv->term, GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND_DEFAULT, &c) == GHOSTTY_SUCCESS) {
    return 1;
  }
  return 0;
}
