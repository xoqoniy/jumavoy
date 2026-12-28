import { Type, type FunctionDeclaration } from '@google/genai';

export const executeMacroDeclaration: FunctionDeclaration = {
  name: 'execute_macro',
  description:
    'Execute a deterministic batch of 1-12 sequential browser actions on the current page in one turn. Batch all visible form fields and the Next/Submit click together. Execution stops early if navigation, a validation alert, or an irreversible review gate occurs.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      steps: {
        type: Type.ARRAY,
        description: 'Ordered atomic actions to run sequentially.',
        items: {
          type: Type.OBJECT,
          properties: {
            action: {
              type: Type.STRING,
              enum: ['click', 'fill', 'select', 'press_key', 'scroll', 'upload_file', 'wait'],
              description: 'Action verb.',
            },
            ref_id: {
              type: Type.INTEGER,
              description:
                'Target [ref] ID from Spatial-DOM (required for click, fill, select, upload_file; optional for scroll/press_key).',
            },
            value: {
              type: Type.STRING,
              description:
                'For fill: text string. For select: visible option label. For press_key: key name (Enter, Tab, Escape, ArrowDown, ArrowUp, Space). For upload_file: "resume" or staged file name.',
            },
            delta_y: {
              type: Type.INTEGER,
              description: 'For scroll: vertical pixels (+down, -up, e.g. 500 or -400).',
            },
            wait_ms: {
              type: Type.INTEGER,
              description: 'For wait: milliseconds to pause (100..3000).',
            },
            is_irreversible: {
              type: Type.BOOLEAN,
              description:
                'Set true if this step submits an application, sends a message/email, confirms payment/checkout, or deletes data.',
            },
          },
          required: ['action'],
        },
      },
      rationale: {
        type: Type.STRING,
        description: 'Brief 1-sentence human-readable summary of what this batch accomplishes.',
      },
    },
    required: ['steps', 'rationale'],
  },
};

export const manageTabsDeclaration: FunctionDeclaration = {
  name: 'manage_tabs',
  description:
    'Open, switch, navigate, reload, go back, list, or close browser tabs inside the Jumavoy tab group for multi-tab workflows.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      operation: {
        type: Type.STRING,
        enum: ['open', 'switch', 'navigate', 'go_back', 'reload', 'close', 'list'],
      },
      url: {
        type: Type.STRING,
        description: 'Full https:// URL (required for open and navigate).',
      },
      tab_id: {
        type: Type.INTEGER,
        description: 'Target tab ID (required for switch and close).',
      },
    },
    required: ['operation'],
  },
};

export const inspectRegionCropDeclaration: FunctionDeclaration = {
  name: 'inspect_region_crop',
  description:
    'Capture a compact 350x250px WebP visual crop around a specific coordinate or [ref] element. Use ONLY for <canvas>, unlabeled icon buttons, or after a failed click.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      ref_id: {
        type: Type.INTEGER,
        description: 'Optional [ref] ID to center the 350x250 crop on.',
      },
      x: {
        type: Type.INTEGER,
        description: 'Viewport CSS X center coordinate if ref_id is omitted.',
      },
      y: {
        type: Type.INTEGER,
        description: 'Viewport CSS Y center coordinate if ref_id is omitted.',
      },
      reason: {
        type: Type.STRING,
        description: 'Short reason why visual inspection is required.',
      },
    },
    required: ['reason'],
  },
};

export const readSectionDeclaration: FunctionDeclaration = {
  name: 'read_section',
  description:
    'Read plain text content from the current viewport, a specific layout zone, a [ref] container, or full document outline without bloating the Spatial-DOM. Supports pagination via chunk_index.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      zone: {
        type: Type.STRING,
        enum: ['MAIN', 'MODAL', 'LEFT-LIST', 'SIDEBAR', 'HEADER', 'FOOTER'],
        description: 'Layout zone to extract text from (if ref_id is not specified).',
      },
      ref_id: {
        type: Type.INTEGER,
        description: 'Specific element [ref] ID to read innerText from.',
      },
      max_chars: {
        type: Type.INTEGER,
        description: 'Maximum characters to return (default 1400, max 2400).',
      },
      scope: {
        type: Type.STRING,
        enum: ['viewport', 'element', 'full_outline'],
        description:
          'Extraction scope: "viewport" reads text currently visible at the active scroll offset, "element" reads the targeted container, "full_outline" summarizes all page headings/sections.',
      },
      chunk_index: {
        type: Type.INTEGER,
        description: 'Zero-based pagination chunk index for reading subsequent slices of long text (default 0).',
      },
    },
  },
};

export const findOnPageDeclaration: FunctionDeclaration = {
  name: 'find_on_page',
  description:
    'Search all text and interactive labels across the entire DOM (including inner scrollable panes, Shadow DOM, and iframes) in <25ms. Use on long pages instead of blind manual scrolling.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description: 'Case-insensitive keyword or phrase to locate on the page.',
      },
      max_results: {
        type: Type.INTEGER,
        description: 'Maximum ranked matches to return (default 6, max 12).',
      },
      auto_scroll: {
        type: Type.BOOLEAN,
        description: 'When true, automatically scrolls the top match into the center of the viewport.',
      },
    },
    required: ['query'],
  },
};

export const scrollToDeclaration: FunctionDeclaration = {
  name: 'scroll_to',
  description:
    'Programmatically scroll the owning inner scrollable container or page to a specific [ref] element, text heading/snippet, pane_id, or jump position (top/middle/bottom/next_page/prev_page) in one turn.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      ref_id: {
        type: Type.INTEGER,
        description: 'Target [ref] ID to scroll into the center of the viewport.',
      },
      text: {
        type: Type.STRING,
        description: 'Heading or text snippet (e.g. from [PAGE_OUTLINE] or find_on_page) to scroll into view.',
      },
      pane_id: {
        type: Type.STRING,
        description: 'Optional scrollable pane ID from SCROLL_PANES (e.g. "S1") to scroll directly.',
      },
      position: {
        type: Type.STRING,
        enum: ['top', 'middle', 'bottom', 'next_page', 'prev_page'],
        description: 'Jump position within the target scroll pane or document.',
      },
    },
  },
};

export const requestUserReviewDeclaration: FunctionDeclaration = {
  name: 'request_user_review',
  description:
    'Pause automation and ask the user to review, edit, or approve an irreversible action (or supply missing personal info not in Profile Vault).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      title: {
        type: Type.STRING,
        description: 'Short editorial heading (e.g. "Confirm Application Submission").',
      },
      summary: {
        type: Type.STRING,
        description: 'Exact details of what will be submitted, sent, paid, or deleted.',
      },
      target_ref_id: {
        type: Type.INTEGER,
        description: 'The [ref] ID of the irreversible button to click upon approval.',
      },
      fields_preview: {
        type: Type.ARRAY,
        description: 'Optional key-value summary of filled fields for the user to verify or edit.',
        items: {
          type: Type.OBJECT,
          properties: {
            label: { type: Type.STRING },
            value: { type: Type.STRING },
            ref_id: { type: Type.INTEGER },
          },
          required: ['label', 'value'],
        },
      },
    },
    required: ['title', 'summary'],
  },
};

export const completeTaskDeclaration: FunctionDeclaration = {
  name: 'complete_task',
  description: 'Call when the user goal is fully accomplished or cannot proceed further.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      status: {
        type: Type.STRING,
        enum: ['success', 'partial', 'blocked'],
      },
      summary: {
        type: Type.STRING,
        description: 'Concise plain-language summary of actions completed and outcomes.',
      },
    },
    required: ['status', 'summary'],
  },
};

export const JUMAVOY_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  executeMacroDeclaration,
  manageTabsDeclaration,
  inspectRegionCropDeclaration,
  readSectionDeclaration,
  findOnPageDeclaration,
  scrollToDeclaration,
  requestUserReviewDeclaration,
  completeTaskDeclaration,
];
