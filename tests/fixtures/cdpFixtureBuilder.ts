import type {
  CdpAXNode,
  CdpAXTreeResult,
  CdpDOMSnapshotDocument,
  CdpDOMSnapshotResult,
  CdpLayoutMetricsResult,
} from '../../src/background/cdp/spatialDistiller';

export interface FixtureNodeSpec {
  tag: string;
  backendNodeId: number;
  parentIndex: number;
  attrs?: Record<string, string>;
  text?: string;
  bounds?: [number, number, number, number]; // [x, y, w, h] in document CSS px
  styles?: {
    display?: string;
    visibility?: string;
    opacity?: string;
    pointerEvents?: string;
    overflow?: string;
    overflowY?: string;
    position?: string;
    zIndex?: string;
    cursor?: string;
    backgroundColor?: string;
  };
  paintOrder?: number;
  isClickable?: boolean;
  inputValue?: string;
  inputChecked?: boolean;
  optionSelected?: boolean;
  axRole?: string;
  axName?: string;
  axValue?: string;
  axProps?: Record<string, boolean | string>;
  axIgnored?: boolean;
  contentDocumentIndex?: number;
  shadowRootType?: 'open' | 'closed';
}

export class CdpFixtureBuilder {
  private strings: string[] = [''];
  private stringMap = new Map<string, number>([['', 0]]);
  private documents: CdpDOMSnapshotDocument[] = [];
  private axNodes: CdpAXNode[] = [];
  private axCounter = 1;

  intern(s: string): number {
    const existing = this.stringMap.get(s);
    if (existing !== undefined) return existing;
    const idx = this.strings.length;
    this.strings.push(s);
    this.stringMap.set(s, idx);
    return idx;
  }

  addDocument(
    opts: {
      url?: string;
      title?: string;
      frameId?: string;
      scrollOffsetX?: number;
      scrollOffsetY?: number;
      contentWidth?: number;
      contentHeight?: number;
    },
    specs: FixtureNodeSpec[]
  ): number {
    const parentIndex: number[] = [];
    const nodeType: number[] = [];
    const nodeName: number[] = [];
    const nodeValue: number[] = [];
    const backendNodeId: number[] = [];
    const attributes: number[][] = [];
    const clickableIndex: number[] = [];
    const inputValIndex: number[] = [];
    const inputValValue: number[] = [];
    const inputCheckedIndex: number[] = [];
    const optionSelectedIndex: number[] = [];
    const contentDocIndex: number[] = [];
    const contentDocValue: number[] = [];
    const shadowRootIndex: number[] = [];
    const shadowRootValue: number[] = [];

    const layoutNodeIndex: number[] = [];
    const layoutStyles: number[][] = [];
    const layoutBounds: number[][] = [];
    const layoutText: number[] = [];
    const layoutPaintOrders: number[] = [];

    // First create element nodes
    for (let i = 0; i < specs.length; i++) {
      const s = specs[i];
      parentIndex.push(s.parentIndex);
      nodeType.push(1);
      nodeName.push(this.intern(s.tag.toUpperCase()));
      nodeValue.push(this.intern(''));
      backendNodeId.push(s.backendNodeId);

      const attrPairs: number[] = [];
      if (s.attrs) {
        for (const [k, v] of Object.entries(s.attrs)) {
          attrPairs.push(this.intern(k), this.intern(v));
        }
      }
      attributes.push(attrPairs);

      if (s.isClickable) clickableIndex.push(i);
      if (s.inputValue !== undefined) {
        inputValIndex.push(i);
        inputValValue.push(this.intern(s.inputValue));
      }
      if (s.inputChecked) inputCheckedIndex.push(i);
      if (s.optionSelected) optionSelectedIndex.push(i);
      if (s.contentDocumentIndex !== undefined) {
        contentDocIndex.push(i);
        contentDocValue.push(s.contentDocumentIndex);
      }
      if (s.shadowRootType) {
        shadowRootIndex.push(i);
        shadowRootValue.push(this.intern(s.shadowRootType));
      }

      if (s.bounds) {
        layoutNodeIndex.push(i);
        const st = s.styles ?? {};
        layoutStyles.push([
          this.intern(st.display ?? 'block'),
          this.intern(st.visibility ?? 'visible'),
          this.intern(st.opacity ?? '1'),
          this.intern(st.pointerEvents ?? 'auto'),
          this.intern(st.overflow ?? 'visible'),
          this.intern(st.overflowY ?? 'visible'),
          this.intern(st.position ?? 'static'),
          this.intern(st.zIndex ?? 'auto'),
          this.intern(st.cursor ?? (s.isClickable ? 'pointer' : 'auto')),
          this.intern(st.backgroundColor ?? 'rgba(0, 0, 0, 0)'),
        ]);
        layoutBounds.push([...s.bounds]);
        layoutText.push(s.text ? this.intern(s.text) : -1);
        layoutPaintOrders.push(s.paintOrder ?? i + 1);
      }

      if (s.axRole || s.axName || s.axValue || s.axProps) {
        this.axNodes.push({
          nodeId: `ax-${this.axCounter++}`,
          ignored: s.axIgnored ?? false,
          backendDOMNodeId: s.backendNodeId,
          role: s.axRole ? { type: 'role', value: s.axRole } : undefined,
          name: s.axName ? { type: 'computedString', value: s.axName } : undefined,
          value: s.axValue !== undefined ? { type: 'string', value: s.axValue } : undefined,
          properties: s.axProps
            ? Object.entries(s.axProps).map(([name, value]) => ({
                name,
                value: { type: typeof value, value },
              }))
            : undefined,
        });
      }
    }

    // Append text nodes (nodeType = 3) for specs with text
    for (let i = 0; i < specs.length; i++) {
      const s = specs[i];
      if (!s.text) continue;
      parentIndex.push(i);
      nodeType.push(3);
      nodeName.push(this.intern('#text'));
      nodeValue.push(this.intern(s.text));
      backendNodeId.push(s.backendNodeId + 500_000);
      attributes.push([]);
    }

    const doc: CdpDOMSnapshotDocument = {
      documentURL: this.intern(opts.url ?? 'https://example.com'),
      title: this.intern(opts.title ?? 'Example'),
      frameId: opts.frameId ? this.intern(opts.frameId) : undefined,
      scrollOffsetX: opts.scrollOffsetX ?? 0,
      scrollOffsetY: opts.scrollOffsetY ?? 0,
      contentWidth: opts.contentWidth ?? 1440,
      contentHeight: opts.contentHeight ?? 2400,
      nodes: {
        parentIndex,
        nodeType,
        nodeName,
        nodeValue,
        backendNodeId,
        attributes,
        isClickable: { index: clickableIndex },
        inputValue: { index: inputValIndex, value: inputValValue },
        inputChecked: { index: inputCheckedIndex },
        optionSelected: { index: optionSelectedIndex },
        contentDocumentIndex: { index: contentDocIndex, value: contentDocValue },
        shadowRootType: { index: shadowRootIndex, value: shadowRootValue },
      },
      layout: {
        nodeIndex: layoutNodeIndex,
        styles: layoutStyles,
        bounds: layoutBounds,
        text: layoutText,
        paintOrders: layoutPaintOrders,
      },
    };

    const docIdx = this.documents.length;
    this.documents.push(doc);
    return docIdx;
  }

  build(layoutMetrics?: CdpLayoutMetricsResult): {
    domSnapshot: CdpDOMSnapshotResult;
    axTree: CdpAXTreeResult;
    layoutMetrics: CdpLayoutMetricsResult;
  } {
    return {
      domSnapshot: {
        documents: this.documents,
        strings: this.strings,
      },
      axTree: {
        nodes: this.axNodes,
      },
      layoutMetrics: layoutMetrics ?? {
        cssVisualViewport: {
          pageX: 0,
          pageY: 0,
          clientWidth: 1440,
          clientHeight: 900,
          scale: 1,
        },
        cssContentSize: {
          width: 1440,
          height: 2400,
        },
      },
    };
  }
}
