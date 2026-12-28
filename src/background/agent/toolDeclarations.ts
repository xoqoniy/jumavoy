import { Type, type FunctionDeclaration } from '@google/genai';

export const executeMacroDeclaration: FunctionDeclaration = {
  name: 'execute_macro',
  description: 'Run 1-12 actions (click|fill|select|press_key|scroll|upload_file|wait).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      steps: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            action: { type: Type.STRING },
            ref_id: { type: Type.INTEGER },
            text: { type: Type.STRING },
            nth: { type: Type.INTEGER },
            near_ref: { type: Type.INTEGER },
            value: { type: Type.STRING },
            delta_y: { type: Type.INTEGER },
            is_irreversible: { type: Type.BOOLEAN },
          },
          required: ['action'],
        },
      },
      rationale: { type: Type.STRING },
    },
    required: ['steps'],
  },
};

export const runRoutineDeclaration: FunctionDeclaration = {
  name: 'run_routine',
  description: 'Loop scroll_to|click|wait locally until stop.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      steps: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            action: { type: Type.STRING },
            text: { type: Type.STRING },
            ref_id: { type: Type.INTEGER },
            position: { type: Type.STRING },
            pane: { type: Type.STRING },
          },
          required: ['action'],
        },
      },
      until: { type: Type.ARRAY, items: { type: Type.STRING } },
      max_iterations: { type: Type.INTEGER },
    },
    required: ['steps'],
  },
};

export const inspectPageDeclaration: FunctionDeclaration = {
  name: 'inspect_page',
  description: 'op=find|scroll|read|crop.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      op: { type: Type.STRING },
      query: { type: Type.STRING },
      ref_id: { type: Type.INTEGER },
      pane_id: { type: Type.STRING },
      position: { type: Type.STRING },
    },
    required: ['op'],
  },
};

export const manageTabsDeclaration: FunctionDeclaration = {
  name: 'manage_tabs',
  description: 'open|switch|navigate|go_back|reload|close|list.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      operation: { type: Type.STRING },
      url: { type: Type.STRING },
      tab_id: { type: Type.INTEGER },
    },
    required: ['operation'],
  },
};

export const requestUserReviewDeclaration: FunctionDeclaration = {
  name: 'request_user_review',
  description: 'Pause for approval.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      summary: { type: Type.STRING },
      target_ref_id: { type: Type.INTEGER },
    },
    required: ['title', 'summary'],
  },
};

export const completeTaskDeclaration: FunctionDeclaration = {
  name: 'complete_task',
  description: 'Finish: success|partial|blocked.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      status: { type: Type.STRING },
      summary: { type: Type.STRING },
    },
    required: ['status', 'summary'],
  },
};

export const JUMAVOY_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  executeMacroDeclaration,
  runRoutineDeclaration,
  inspectPageDeclaration,
  manageTabsDeclaration,
  requestUserReviewDeclaration,
  completeTaskDeclaration,
];
