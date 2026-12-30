/**
 * Zero-dependency W3C/MDN CSS reference database:
 * - Standard CSS + SVG + Logical + Modern CSS4 properties with Baseline status & values
 * - At-rules (CSS, SCSS, Less, PostCSS, Tailwind v3/v4)
 * - Pseudo-classes & pseudo-elements
 * - CSS functions with parameter signatures for Signature Help
 * - Shorthand-to-longhand map & Concentric property sort order
 */

export type BaselineStatus = 'widely' | 'newly' | 'limited';

export interface PropertyInfo {
  name: string;
  description: string;
  syntax?: string;
  initial?: string;
  inherited?: boolean;
  values?: readonly string[];
  baseline?: BaselineStatus;
  deprecated?: boolean;
}

export interface AtRuleInfo {
  name: string;
  description: string;
  syntax?: string;
  baseline?: BaselineStatus;
  dialect?: 'css' | 'scss' | 'less' | 'tailwind' | 'postcss';
}

export interface FunctionInfo {
  name: string;
  signature: string;
  params: readonly { label: string; doc: string }[];
  description: string;
  baseline?: BaselineStatus;
}

export interface PseudoInfo {
  name: string;
  kind: 'class' | 'element';
  description: string;
  baseline?: BaselineStatus;
}

export const GLOBAL_KEYWORDS = ['inherit', 'initial', 'unset', 'revert', 'revert-layer'] as const;

/** Rich property definitions for hover, completion, and Baseline checks. */
const RICH_PROPERTIES: readonly PropertyInfo[] = [
  // Layout & Display
  { name: 'display', description: 'Sets whether an element is treated as a block or inline box and the layout used for its children.', initial: 'inline', inherited: false, baseline: 'widely', values: ['none', 'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'flow-root', 'contents', 'table', 'table-row', 'table-cell', 'list-item', 'subgrid'] },
  { name: 'position', description: 'Sets how an element is positioned in a document.', initial: 'static', inherited: false, baseline: 'widely', values: ['static', 'relative', 'absolute', 'fixed', 'sticky'] },
  { name: 'inset', description: 'Shorthand for top, right, bottom, and left offsets.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '0'] },
  { name: 'inset-inline', description: 'Logical inline start and end offsets.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '0'] },
  { name: 'inset-block', description: 'Logical block start and end offsets.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '0'] },
  { name: 'top', description: 'Vertical position of a positioned element.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '0'] },
  { name: 'right', description: 'Horizontal right position of a positioned element.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '0'] },
  { name: 'bottom', description: 'Vertical bottom position of a positioned element.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '0'] },
  { name: 'left', description: 'Horizontal left position of a positioned element.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '0'] },
  { name: 'z-index', description: 'Sets the z-order of a positioned element and its descendants.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '0', '1', '10', '100'] },
  { name: 'isolation', description: 'Determines whether an element must create a new stacking context.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'isolate'] },
  { name: 'overflow', description: 'Shorthand for overflow-x and overflow-y.', initial: 'visible', inherited: false, baseline: 'widely', values: ['visible', 'hidden', 'clip', 'scroll', 'auto'] },
  { name: 'overflow-x', description: 'Horizontal overflow behavior.', initial: 'visible', inherited: false, baseline: 'widely', values: ['visible', 'hidden', 'clip', 'scroll', 'auto'] },
  { name: 'overflow-y', description: 'Vertical overflow behavior.', initial: 'visible', inherited: false, baseline: 'widely', values: ['visible', 'hidden', 'clip', 'scroll', 'auto'] },
  { name: 'overscroll-behavior', description: 'Controls browser scroll chaining and bounce effects.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'contain', 'none'] },
  { name: 'visibility', description: 'Shows or hides an element without changing document layout.', initial: 'visible', inherited: true, baseline: 'widely', values: ['visible', 'hidden', 'collapse'] },
  { name: 'float', description: 'Places an element on the left or right side of its container.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'left', 'right', 'inline-start', 'inline-end'] },
  { name: 'clear', description: 'Sets whether an element must be moved below floating elements.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'left', 'right', 'both', 'inline-start', 'inline-end'] },

  // Flexbox & Grid
  { name: 'flex', description: 'Shorthand for flex-grow, flex-shrink, and flex-basis.', initial: '0 1 auto', inherited: false, baseline: 'widely', values: ['none', 'auto', '1', '0 1 auto', '1 1 0%'] },
  { name: 'flex-direction', description: 'Sets how flex items are placed in the flex container.', initial: 'row', inherited: false, baseline: 'widely', values: ['row', 'row-reverse', 'column', 'column-reverse'] },
  { name: 'flex-wrap', description: 'Sets whether flex items wrap onto multiple lines.', initial: 'nowrap', inherited: false, baseline: 'widely', values: ['nowrap', 'wrap', 'wrap-reverse'] },
  { name: 'flex-flow', description: 'Shorthand for flex-direction and flex-wrap.', initial: 'row nowrap', inherited: false, baseline: 'widely', values: ['row nowrap', 'row wrap', 'column nowrap', 'column wrap'] },
  { name: 'flex-grow', description: 'Sets the flex grow factor of a flex item.', initial: '0', inherited: false, baseline: 'widely', values: ['0', '1'] },
  { name: 'flex-shrink', description: 'Sets the flex shrink factor of a flex item.', initial: '1', inherited: false, baseline: 'widely', values: ['0', '1'] },
  { name: 'flex-basis', description: 'Sets the initial main size of a flex item.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '0', 'content', 'max-content', 'min-content', 'fit-content'] },
  { name: 'grid-template-columns', description: 'Defines line names and track sizing functions of grid columns.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'subgrid', 'repeat(auto-fit, minmax(16rem, 1fr))', '1fr'] },
  { name: 'grid-template-rows', description: 'Defines line names and track sizing functions of grid rows.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'subgrid', 'auto', '1fr'] },
  { name: 'grid-template-areas', description: 'Specifies named grid areas.', initial: 'none', inherited: false, baseline: 'widely', values: ['none'] },
  { name: 'grid-auto-flow', description: 'Controls how auto-placed items get inserted in the grid.', initial: 'row', inherited: false, baseline: 'widely', values: ['row', 'column', 'dense', 'row dense', 'column dense'] },
  { name: 'grid-column', description: 'Shorthand for grid-column-start and grid-column-end.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '1 / -1', 'span 2'] },
  { name: 'grid-row', description: 'Shorthand for grid-row-start and grid-row-end.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '1 / -1', 'span 2'] },
  { name: 'gap', description: 'Sets the gutters between rows and columns in Grid, Flexbox, and Multi-column layouts.', initial: 'normal', inherited: false, baseline: 'widely', values: ['0', '0.5rem', '1rem', '1.5rem'] },
  { name: 'row-gap', description: 'Sets the size of the gap between rows.', initial: 'normal', inherited: false, baseline: 'widely', values: ['normal', '0', '1rem'] },
  { name: 'column-gap', description: 'Sets the size of the gap between columns.', initial: 'normal', inherited: false, baseline: 'widely', values: ['normal', '0', '1rem'] },
  { name: 'align-items', description: 'Sets align-self on all direct children as a group.', initial: 'normal', inherited: false, baseline: 'widely', values: ['normal', 'stretch', 'center', 'start', 'end', 'flex-start', 'flex-end', 'baseline'] },
  { name: 'align-content', description: 'Sets distribution of space between and around content items along the cross axis.', initial: 'normal', inherited: false, baseline: 'widely', values: ['normal', 'center', 'start', 'end', 'space-between', 'space-around', 'space-evenly', 'stretch'] },
  { name: 'align-self', description: 'Overrides a grid or flex item align-items value.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'normal', 'center', 'start', 'end', 'stretch', 'baseline'] },
  { name: 'justify-content', description: 'Defines how the browser distributes space along the main/inline axis.', initial: 'normal', inherited: false, baseline: 'widely', values: ['normal', 'center', 'start', 'end', 'flex-start', 'flex-end', 'space-between', 'space-around', 'space-evenly', 'stretch'] },
  { name: 'justify-items', description: 'Defines the default justify-self for all items of the box.', initial: 'legacy', inherited: false, baseline: 'widely', values: ['normal', 'stretch', 'center', 'start', 'end', 'baseline'] },
  { name: 'justify-self', description: 'Sets the way a box is justified inside its alignment container.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'normal', 'stretch', 'center', 'start', 'end'] },
  { name: 'place-items', description: 'Shorthand for align-items and justify-items.', initial: 'normal', inherited: false, baseline: 'widely', values: ['center', 'start', 'end', 'stretch'] },
  { name: 'place-content', description: 'Shorthand for align-content and justify-content.', initial: 'normal', inherited: false, baseline: 'widely', values: ['center', 'start', 'end', 'space-between', 'stretch'] },
  { name: 'place-self', description: 'Shorthand for align-self and justify-self.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'center', 'start', 'end', 'stretch'] },
  { name: 'order', description: 'Sets the order to lay out an item in a flex or grid container.', initial: '0', inherited: false, baseline: 'widely', values: ['0', '1', '-1'] },

  // Box Model & Sizing
  { name: 'box-sizing', description: 'Sets how the total width and height of an element is calculated.', initial: 'content-box', inherited: false, baseline: 'widely', values: ['border-box', 'content-box'] },
  { name: 'width', description: 'Sets an element width.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '100%', 'min-content', 'max-content', 'fit-content', 'stretch'] },
  { name: 'height', description: 'Sets an element height.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '100%', '100dvh', 'min-content', 'max-content', 'fit-content'] },
  { name: 'min-width', description: 'Sets the minimum width of an element.', initial: 'auto', inherited: false, baseline: 'widely', values: ['0', 'auto', 'min-content', 'max-content', 'fit-content'] },
  { name: 'max-width', description: 'Sets the maximum width of an element.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', '100%', 'min-content', 'max-content', 'fit-content'] },
  { name: 'min-height', description: 'Sets the minimum height of an element.', initial: 'auto', inherited: false, baseline: 'widely', values: ['0', 'auto', '100dvh', '100svh'] },
  { name: 'max-height', description: 'Sets the maximum height of an element.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', '100%', '100dvh'] },
  { name: 'inline-size', description: 'Logical width in horizontal writing modes.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '100%', 'min-content', 'max-content', 'fit-content'] },
  { name: 'block-size', description: 'Logical height in horizontal writing modes.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '100%', 'min-content', 'max-content', 'fit-content'] },
  { name: 'aspect-ratio', description: 'Sets a preferred aspect ratio for the box.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', '1 / 1', '16 / 9', '4 / 3'] },
  { name: 'margin', description: 'Shorthand for margin-top, margin-right, margin-bottom, and margin-left.', initial: '0', inherited: false, baseline: 'widely', values: ['0', 'auto', '0 auto'] },
  { name: 'margin-inline', description: 'Logical inline start and end margins.', initial: '0', inherited: false, baseline: 'widely', values: ['0', 'auto'] },
  { name: 'margin-block', description: 'Logical block start and end margins.', initial: '0', inherited: false, baseline: 'widely', values: ['0', 'auto'] },
  { name: 'padding', description: 'Shorthand for padding-top, padding-right, padding-bottom, and padding-left.', initial: '0', inherited: false, baseline: 'widely', values: ['0', '0.5rem', '1rem'] },
  { name: 'padding-inline', description: 'Logical inline start and end padding.', initial: '0', inherited: false, baseline: 'widely', values: ['0', '1rem'] },
  { name: 'padding-block', description: 'Logical block start and end padding.', initial: '0', inherited: false, baseline: 'widely', values: ['0', '1rem'] },

  // Colors & Backgrounds
  { name: 'color', description: 'Sets the foreground color value of an element text and text decorations.', initial: 'canvastext', inherited: true, baseline: 'widely', values: ['currentColor', 'transparent'] },
  { name: 'color-scheme', description: 'Indicates which color schemes an element can comfortably be rendered in.', initial: 'normal', inherited: true, baseline: 'widely', values: ['normal', 'light', 'dark', 'light dark', 'only light', 'only dark'] },
  { name: 'accent-color', description: 'Sets the accent color for user-interface controls generated by some elements.', initial: 'auto', inherited: true, baseline: 'widely', values: ['auto'] },
  { name: 'background', description: 'Shorthand for all background style properties.', initial: 'transparent', inherited: false, baseline: 'widely', values: ['none', 'transparent', 'currentColor'] },
  { name: 'background-color', description: 'Sets the background color of an element.', initial: 'transparent', inherited: false, baseline: 'widely', values: ['transparent', 'currentColor'] },
  { name: 'background-image', description: 'Sets one or more background images on an element.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'linear-gradient()', 'radial-gradient()', 'conic-gradient()', 'url()'] },
  { name: 'background-size', description: 'Sets the size of the element background image.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'cover', 'contain'] },
  { name: 'background-position', description: 'Sets the initial position for each background image.', initial: '0% 0%', inherited: false, baseline: 'widely', values: ['center', 'top', 'bottom', 'left', 'right'] },
  { name: 'background-repeat', description: 'Sets how background images are repeated.', initial: 'repeat', inherited: false, baseline: 'widely', values: ['repeat', 'no-repeat', 'repeat-x', 'repeat-y', 'space', 'round'] },
  { name: 'opacity', description: 'Sets the opacity of an element.', initial: '1', inherited: false, baseline: 'widely', values: ['0', '0.5', '1'] },

  // Borders & Outlines
  { name: 'border', description: 'Shorthand for border-width, border-style, and border-color.', initial: 'medium none currentColor', inherited: false, baseline: 'widely', values: ['none', '1px solid currentColor'] },
  { name: 'border-radius', description: 'Rounds the corners of an element outer border edge.', initial: '0', inherited: false, baseline: 'widely', values: ['0', '0.25rem', '0.5rem', '9999px', '50%'] },
  { name: 'border-color', description: 'Sets the color of an element four borders.', initial: 'currentColor', inherited: false, baseline: 'widely', values: ['transparent', 'currentColor'] },
  { name: 'border-style', description: 'Sets the line style for all four sides of an element border.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'inset', 'outset'] },
  { name: 'border-width', description: 'Sets the width of an element border.', initial: 'medium', inherited: false, baseline: 'widely', values: ['0', '1px', '2px', 'thin', 'medium', 'thick'] },
  { name: 'outline', description: 'Shorthand for outline-width, outline-style, and outline-color.', initial: 'invert none medium', inherited: false, baseline: 'widely', values: ['none', '2px solid currentColor'] },
  { name: 'outline-offset', description: 'Sets the amount of space between an outline and the edge or border of an element.', initial: '0', inherited: false, baseline: 'widely', values: ['0', '2px', '4px'] },
  { name: 'box-shadow', description: 'Adds shadow effects around an element frame.', initial: 'none', inherited: false, baseline: 'widely', values: ['none'] },

  // Typography
  { name: 'font', description: 'Shorthand for font-style, font-variant, font-weight, font-size, line-height, and font-family.', initial: 'depends on UA', inherited: true, baseline: 'widely' },
  { name: 'font-family', description: 'Specifies a prioritized list of font family names.', initial: 'depends on UA', inherited: true, baseline: 'widely', values: ['system-ui, sans-serif', 'ui-monospace, monospace', 'serif', 'sans-serif', 'monospace'] },
  { name: 'font-size', description: 'Sets the size of the font.', initial: 'medium', inherited: true, baseline: 'widely', values: ['0.875rem', '1rem', '1.25rem', '1.5rem', '2rem'] },
  { name: 'font-weight', description: 'Sets the weight (or boldness) of the font.', initial: 'normal', inherited: true, baseline: 'widely', values: ['normal', 'bold', '100', '200', '300', '400', '500', '600', '700', '800', '900'] },
  { name: 'font-style', description: 'Sets whether a font should be styled with a normal, italic, or oblique face.', initial: 'normal', inherited: true, baseline: 'widely', values: ['normal', 'italic', 'oblique'] },
  { name: 'font-display', description: 'Determines how a font face is displayed based on whether and when it is downloaded.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'block', 'swap', 'fallback', 'optional'] },
  { name: 'line-height', description: 'Sets the height of a line box.', initial: 'normal', inherited: true, baseline: 'widely', values: ['normal', '1', '1.25', '1.5', '1.75'] },
  { name: 'letter-spacing', description: 'Sets horizontal spacing behavior between text characters.', initial: 'normal', inherited: true, baseline: 'widely', values: ['normal', '-0.025em', '0.025em', '0.05em'] },
  { name: 'text-align', description: 'Sets the horizontal alignment of inline-level content.', initial: 'start', inherited: true, baseline: 'widely', values: ['start', 'end', 'left', 'right', 'center', 'justify'] },
  { name: 'text-decoration', description: 'Sets the appearance of decorative lines on text.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'underline', 'line-through', 'overline'] },
  { name: 'text-transform', description: 'Specifies how to capitalize an element text.', initial: 'none', inherited: true, baseline: 'widely', values: ['none', 'capitalize', 'uppercase', 'lowercase'] },
  { name: 'text-overflow', description: 'Sets how hidden overflow content is signaled to users.', initial: 'clip', inherited: false, baseline: 'widely', values: ['clip', 'ellipsis'] },
  { name: 'text-wrap', description: 'Controls how text inside an element is wrapped.', initial: 'wrap', inherited: true, baseline: 'newly', values: ['wrap', 'nowrap', 'balance', 'pretty', 'stable'] },
  { name: 'white-space', description: 'Sets how white space inside an element is handled.', initial: 'normal', inherited: true, baseline: 'widely', values: ['normal', 'nowrap', 'pre', 'pre-wrap', 'pre-line', 'break-spaces'] },
  { name: 'word-break', description: 'Sets whether line breaks appear wherever text would otherwise overflow.', initial: 'normal', inherited: true, baseline: 'widely', values: ['normal', 'break-all', 'keep-all', 'auto-phrase'] },
  { name: 'overflow-wrap', description: 'Applies to inline elements, setting whether the browser should insert line breaks within an unbreakable string.', initial: 'normal', inherited: true, baseline: 'widely', values: ['normal', 'break-word', 'anywhere'] },

  // Transforms, Transitions & Animations
  { name: 'transform', description: 'Lets you rotate, scale, skew, or translate an element.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'translate()', 'scale()', 'rotate()'] },
  { name: 'translate', description: 'Individual translation transform property.', initial: 'none', inherited: false, baseline: 'widely', values: ['none'] },
  { name: 'rotate', description: 'Individual rotation transform property.', initial: 'none', inherited: false, baseline: 'widely', values: ['none'] },
  { name: 'scale', description: 'Individual scale transform property.', initial: 'none', inherited: false, baseline: 'widely', values: ['none'] },
  { name: 'transition', description: 'Shorthand for transition-property, transition-duration, transition-timing-function, and transition-delay.', initial: 'all 0s ease 0s', inherited: false, baseline: 'widely', values: ['none', 'all 150ms ease'] },
  { name: 'transition-behavior', description: 'Specifies whether transitions are started for properties whose animation behavior is discrete.', initial: 'normal', inherited: false, baseline: 'newly', values: ['normal', 'allow-discrete'] },
  { name: 'animation', description: 'Shorthand for animation-* properties.', initial: 'none', inherited: false, baseline: 'widely', values: ['none'] },
  { name: 'animation-name', description: 'Specifies the names of one or more @keyframes at-rules describing the animation.', initial: 'none', inherited: false, baseline: 'widely', values: ['none'] },
  { name: 'animation-timeline', description: 'Specifies the timeline used to control the progress of a CSS animation.', initial: 'auto', inherited: false, baseline: 'limited', values: ['auto', 'none', 'scroll()', 'view()'] },
  { name: 'will-change', description: 'Hints to browsers how an element is expected to change.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'transform', 'opacity', 'scroll-position', 'contents'] },

  // Effects, Filters & Modern CSS4
  { name: 'filter', description: 'Applies graphical effects like blur or color shift to an element.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'blur()', 'brightness()', 'contrast()', 'drop-shadow()', 'grayscale()'] },
  { name: 'backdrop-filter', description: 'Applies graphical effects to the area behind an element.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'blur(8px)'] },
  { name: 'clip-path', description: 'Creates a clipping region that sets what part of an element should be shown.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'inset()', 'circle()', 'polygon()'] },
  { name: 'mix-blend-mode', description: 'Sets how an element content should blend with the background.', initial: 'normal', inherited: false, baseline: 'widely', values: ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference'] },
  { name: 'object-fit', description: 'Sets how the content of a replaced element should be resized to fit its container.', initial: 'fill', inherited: false, baseline: 'widely', values: ['fill', 'contain', 'cover', 'none', 'scale-down'] },
  { name: 'object-position', description: 'Specifies the alignment of the selected replaced element contents.', initial: '50% 50%', inherited: false, baseline: 'widely', values: ['center', 'top', 'bottom', 'left', 'right'] },
  { name: 'cursor', description: 'Sets the mouse cursor to show when the mouse pointer is over an element.', initial: 'auto', inherited: true, baseline: 'widely', values: ['auto', 'default', 'pointer', 'text', 'move', 'not-allowed', 'grab', 'grabbing', 'wait', 'crosshair'] },
  { name: 'pointer-events', description: 'Sets under what circumstances an element can become the target of pointer events.', initial: 'auto', inherited: true, baseline: 'widely', values: ['auto', 'none'] },
  { name: 'user-select', description: 'Controls whether the user can select text.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'none', 'text', 'all'] },
  { name: 'content', description: 'Replaces an element with a generated value (used with ::before and ::after).', initial: 'normal', inherited: false, baseline: 'widely', values: ['normal', 'none', '""'] },
  { name: 'container-type', description: 'Establishes an element as a query container for @container rules.', initial: 'normal', inherited: false, baseline: 'widely', values: ['normal', 'inline-size', 'size', 'scroll-state'] },
  { name: 'container-name', description: 'Specifies a list of query container names used by @container rules.', initial: 'none', inherited: false, baseline: 'widely', values: ['none'] },
  { name: 'container', description: 'Shorthand for container-name and container-type.', initial: 'none / normal', inherited: false, baseline: 'widely', values: ['none'] },
  { name: 'contain', description: 'Indicates that an element and its contents are independent from the rest of the document tree.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'strict', 'content', 'size', 'inline-size', 'layout', 'style', 'paint'] },
  { name: 'content-visibility', description: 'Controls whether or not an element renders its contents at all.', initial: 'visible', inherited: false, baseline: 'newly', values: ['visible', 'auto', 'hidden'] },
  { name: 'scroll-behavior', description: 'Sets the behavior for a scrolling box when scrolling is triggered by navigation or CSSOM.', initial: 'auto', inherited: false, baseline: 'widely', values: ['auto', 'smooth'] },
  { name: 'scroll-snap-type', description: 'Sets how strictly snap points are enforced on the scroll container.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'x mandatory', 'y mandatory', 'both mandatory', 'x proximity', 'y proximity'] },
  { name: 'scroll-snap-align', description: 'Specifies the box snap position as an alignment of its snap area.', initial: 'none', inherited: false, baseline: 'widely', values: ['none', 'start', 'end', 'center'] },
  { name: 'scrollbar-gutter', description: 'Allows authors to reserve space for the scrollbar, preventing unwanted layout shifts.', initial: 'auto', inherited: false, baseline: 'newly', values: ['auto', 'stable', 'stable both-edges'] },
  { name: 'scrollbar-width', description: 'Sets the desired thickness of an element scrollbars.', initial: 'auto', inherited: false, baseline: 'newly', values: ['auto', 'thin', 'none'] },
  { name: 'view-transition-name', description: 'Provides a unique identifier for an element participating in a View Transition.', initial: 'none', inherited: false, baseline: 'newly', values: ['none'] },
  { name: 'anchor-name', description: 'Defines an element as an anchor element for CSS Anchor Positioning.', initial: 'none', inherited: false, baseline: 'limited', values: ['none'] },
  { name: 'position-anchor', description: 'Associates a positioned element with an anchor element.', initial: 'auto', inherited: false, baseline: 'limited', values: ['auto'] },
  { name: 'position-area', description: 'Positions an anchor-positioned element relative to the edges of its anchor.', initial: 'none', inherited: false, baseline: 'limited', values: ['none', 'top', 'bottom', 'left', 'right', 'center'] },
  { name: 'field-sizing', description: 'Enables form controls to adjust their size automatically to fit their content.', initial: 'fixed', inherited: false, baseline: 'limited', values: ['fixed', 'content'] },
  { name: 'interpolate-size', description: 'Allows animating to and from intrinsic sizing keywords like auto.', initial: 'numeric-only', inherited: true, baseline: 'limited', values: ['numeric-only', 'allow-keywords'] },
  { name: 'subgrid', description: 'Grid track value allowing nested grids to align with parent tracks.', baseline: 'widely' },

  // @property descriptors
  { name: 'syntax', description: 'Descriptor in @property defining the grammar of a registered custom property.', initial: '*', inherited: false, baseline: 'newly', values: ["'*'", "'<color>'", "'<length>'", "'<number>'", "'<percentage>'", "'<angle>'", "'<integer>'", "'<time>'"] },
  { name: 'inherits', description: 'Descriptor in @property specifying whether the custom property inherits by default.', initial: 'true', inherited: false, baseline: 'newly', values: ['true', 'false'] },
  { name: 'initial-value', description: 'Descriptor in @property setting the default value of a registered custom property.', inherited: false, baseline: 'newly' },

  // Deprecated properties
  { name: 'clip', description: 'Deprecated. Use clip-path instead.', initial: 'auto', inherited: false, baseline: 'widely', deprecated: true },
  { name: 'word-wrap', description: 'Legacy alias for overflow-wrap.', initial: 'normal', inherited: true, baseline: 'widely', deprecated: true },
  { name: 'page-break-before', description: 'Legacy alias for break-before.', initial: 'auto', inherited: false, baseline: 'widely', deprecated: true },
  { name: 'page-break-after', description: 'Legacy alias for break-after.', initial: 'auto', inherited: false, baseline: 'widely', deprecated: true },
  { name: 'page-break-inside', description: 'Legacy alias for break-inside.', initial: 'auto', inherited: false, baseline: 'widely', deprecated: true },
];

export const PROPERTIES: ReadonlyMap<string, PropertyInfo> = new Map(
  RICH_PROPERTIES.map((p) => [p.name, p]),
);

/**
 * Exhaustive set of standard CSS, Logical, SVG, and CSS Modules properties so
 * `unknown-property` never emits false warnings on valid CSS.
 */
const EXTRA_KNOWN_PROPERTIES = [
  'all', 'alignment-baseline', 'anchor-scope', 'animation-composition', 'animation-delay',
  'animation-direction', 'animation-duration', 'animation-fill-mode', 'animation-iteration-count',
  'animation-play-state', 'animation-range', 'animation-range-end', 'animation-range-start',
  'animation-timing-function', 'appearance', 'ascent-override', 'azimuth',
  'backface-visibility', 'background-attachment', 'background-blend-mode', 'background-clip',
  'background-origin', 'background-position-x', 'background-position-y', 'base-palette',
  'baseline-shift', 'baseline-source', 'block-ellipsis', 'border-block', 'border-block-color',
  'border-block-end', 'border-block-end-color', 'border-block-end-style', 'border-block-end-width',
  'border-block-start', 'border-block-start-color', 'border-block-start-style', 'border-block-start-width',
  'border-block-style', 'border-block-width', 'border-bottom', 'border-bottom-color',
  'border-bottom-left-radius', 'border-bottom-right-radius', 'border-bottom-style', 'border-bottom-width',
  'border-collapse', 'border-end-end-radius', 'border-end-start-radius', 'border-image',
  'border-image-outset', 'border-image-repeat', 'border-image-slice', 'border-image-source',
  'border-image-width', 'border-inline', 'border-inline-color', 'border-inline-end',
  'border-inline-end-color', 'border-inline-end-style', 'border-inline-end-width', 'border-inline-start',
  'border-inline-start-color', 'border-inline-start-style', 'border-inline-start-width',
  'border-inline-style', 'border-inline-width', 'border-left', 'border-left-color', 'border-left-style',
  'border-left-width', 'border-right', 'border-right-color', 'border-right-style', 'border-right-width',
  'border-spacing', 'border-start-end-radius', 'border-start-start-radius', 'border-top',
  'border-top-color', 'border-top-left-radius', 'border-top-right-radius', 'border-top-style',
  'border-top-width', 'box-decoration-break', 'break-after', 'break-before', 'break-inside',
  'caption-side', 'caret-color', 'caret-shape', 'clip-rule', 'color-interpolation',
  'color-interpolation-filters', 'color-rendering', 'column-count', 'column-fill', 'column-rule',
  'column-rule-color', 'column-rule-style', 'column-rule-width', 'column-span', 'column-width',
  'columns', 'composes', 'contain-intrinsic-block-size', 'contain-intrinsic-height',
  'contain-intrinsic-inline-size', 'contain-intrinsic-size', 'contain-intrinsic-width',
  'counter-increment', 'counter-reset', 'counter-set', 'cx', 'cy', 'd', 'descent-override',
  'direction', 'dominant-baseline', 'empty-cells', 'fallback', 'fill', 'fill-opacity', 'fill-rule',
  'flood-color', 'flood-opacity', 'font-feature-settings', 'font-kerning', 'font-language-override',
  'font-optical-sizing', 'font-palette', 'font-size-adjust', 'font-stretch', 'font-synthesis',
  'font-synthesis-position', 'font-synthesis-small-caps', 'font-synthesis-style', 'font-synthesis-weight',
  'font-variant', 'font-variant-alternates', 'font-variant-caps', 'font-variant-east-asian',
  'font-variant-emoji', 'font-variant-ligatures', 'font-variant-numeric', 'font-variant-position',
  'font-variation-settings', 'forced-color-adjust', 'grid', 'grid-area', 'grid-auto-columns',
  'grid-auto-rows', 'grid-column-end', 'grid-column-gap', 'grid-column-start', 'grid-gap',
  'grid-row-end', 'grid-row-gap', 'grid-row-start', 'grid-template', 'hanging-punctuation',
  'hyphenate-character', 'hyphenate-limit-chars', 'hyphens', 'image-orientation', 'image-rendering',
  'initial-letter', 'inline-sizing', 'inset-block-end', 'inset-block-start', 'inset-inline-end',
  'inset-inline-start', 'lighting-color', 'line-break', 'line-clamp', 'line-gap-override',
  'list-style', 'list-style-image', 'list-style-position', 'list-style-type', 'margin-block-end',
  'margin-block-start', 'margin-bottom', 'margin-inline-end', 'margin-inline-start', 'margin-left',
  'margin-right', 'margin-top', 'margin-trim', 'marker', 'marker-end', 'marker-mid', 'marker-start',
  'mask', 'mask-border', 'mask-border-mode', 'mask-border-outset', 'mask-border-repeat',
  'mask-border-slice', 'mask-border-source', 'mask-border-width', 'mask-clip', 'mask-composite',
  'mask-image', 'mask-mode', 'mask-origin', 'mask-position', 'mask-repeat', 'mask-size', 'mask-type',
  'math-depth', 'math-shift', 'math-style', 'max-block-size', 'max-inline-size', 'min-block-size',
  'min-inline-size', 'navigation', 'negative', 'offset', 'offset-anchor', 'offset-distance',
  'offset-path', 'offset-position', 'offset-rotate', 'orphans', 'outline-color', 'outline-style',
  'outline-width', 'overflow-anchor', 'overflow-block', 'overflow-clip-margin', 'overflow-inline',
  'overlay', 'override-colors', 'overscroll-behavior-block', 'overscroll-behavior-inline',
  'overscroll-behavior-x', 'overscroll-behavior-y', 'pad', 'padding-block-end', 'padding-block-start',
  'padding-bottom', 'padding-inline-end', 'padding-inline-start', 'padding-left', 'padding-right',
  'padding-top', 'page', 'paint-order', 'perspective', 'perspective-origin', 'position-try',
  'position-try-fallbacks', 'position-try-order', 'position-visibility', 'prefix', 'print-color-adjust',
  'quotes', 'r', 'range', 'reading-flow', 'resize', 'ruby-align', 'ruby-position', 'rx', 'ry',
  'scroll-margin', 'scroll-margin-block', 'scroll-margin-block-end', 'scroll-margin-block-start',
  'scroll-margin-bottom', 'scroll-margin-inline', 'scroll-margin-inline-end', 'scroll-margin-inline-start',
  'scroll-margin-left', 'scroll-margin-right', 'scroll-margin-top', 'scroll-padding',
  'scroll-padding-block', 'scroll-padding-block-end', 'scroll-padding-block-start',
  'scroll-padding-bottom', 'scroll-padding-inline', 'scroll-padding-inline-end',
  'scroll-padding-inline-start', 'scroll-padding-left', 'scroll-padding-right', 'scroll-padding-top',
  'scroll-snap-stop', 'scroll-timeline', 'scroll-timeline-axis', 'scroll-timeline-name',
  'scrollbar-color', 'shape-image-threshold', 'shape-margin', 'shape-outside', 'shape-rendering',
  'size', 'size-adjust', 'speak-as', 'src', 'stop-color', 'stop-opacity', 'stroke', 'stroke-dasharray',
  'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-opacity',
  'stroke-width', 'suffix', 'symbols', 'system', 'tab-size', 'table-layout', 'text-align-last',
  'text-anchor', 'text-autospace', 'text-box', 'text-box-edge', 'text-box-trim',
  'text-combine-upright', 'text-decoration-color', 'text-decoration-line', 'text-decoration-skip-ink',
  'text-decoration-style', 'text-decoration-thickness', 'text-emphasis', 'text-emphasis-color',
  'text-emphasis-position', 'text-emphasis-style', 'text-indent', 'text-justify', 'text-orientation',
  'text-rendering', 'text-shadow', 'text-size-adjust', 'text-spacing-trim', 'text-underline-offset',
  'text-underline-position', 'text-wrap-mode', 'text-wrap-style', 'timeline-scope', 'touch-action',
  'transform-box', 'transform-origin', 'transform-style', 'transition-delay', 'transition-duration',
  'transition-property', 'transition-timing-function', 'types', 'unicode-bidi', 'unicode-range',
  'vector-effect', 'vertical-align', 'view-timeline', 'view-timeline-axis', 'view-timeline-inset',
  'view-timeline-name', 'view-transition-class', 'white-space-collapse', 'widows', 'word-spacing',
  'writing-mode', 'x', 'y', 'zoom',
];

export const KNOWN_PROPERTIES: ReadonlySet<string> = new Set([
  ...PROPERTIES.keys(),
  ...EXTRA_KNOWN_PROPERTIES,
]);

/** Shorthand -> longhands map for override checks and expand/combine refactorings. */
export const SHORTHAND_LONGHANDS: Readonly<Record<string, readonly string[]>> = {
  margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
  padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  inset: ['top', 'right', 'bottom', 'left'],
  border: ['border-width', 'border-style', 'border-color', 'border-top', 'border-right', 'border-bottom', 'border-left'],
  background: ['background-color', 'background-image', 'background-position', 'background-size', 'background-repeat', 'background-origin', 'background-clip', 'background-attachment'],
  font: ['font-style', 'font-variant', 'font-weight', 'font-size', 'line-height', 'font-family'],
  flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
  gap: ['row-gap', 'column-gap'],
  overflow: ['overflow-x', 'overflow-y'],
  outline: ['outline-width', 'outline-style', 'outline-color'],
  transition: ['transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay'],
  animation: ['animation-name', 'animation-duration', 'animation-timing-function', 'animation-delay', 'animation-iteration-count', 'animation-direction', 'animation-fill-mode', 'animation-play-state'],
  'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
  'place-items': ['align-items', 'justify-items'],
  'place-content': ['align-content', 'justify-content'],
  'place-self': ['align-self', 'justify-self'],
  'margin-inline': ['margin-inline-start', 'margin-inline-end'],
  'margin-block': ['margin-block-start', 'margin-block-end'],
  'padding-inline': ['padding-inline-start', 'padding-inline-end'],
  'padding-block': ['padding-block-start', 'padding-block-end'],
};

/** Concentric / outside-in box-model ordering for Sort CSS Properties. */
const CONCENTRIC_LIST = [
  'all', 'content', 'display', 'position', 'inset', 'inset-block', 'inset-inline',
  'top', 'right', 'bottom', 'left', 'z-index', 'isolation',
  'flex', 'flex-flow', 'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis',
  'grid', 'grid-template', 'grid-template-columns', 'grid-template-rows', 'grid-template-areas',
  'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows', 'grid-column', 'grid-row', 'grid-area',
  'place-content', 'place-items', 'place-self', 'align-content', 'align-items', 'align-self',
  'justify-content', 'justify-items', 'justify-self', 'gap', 'row-gap', 'column-gap', 'order',
  'float', 'clear', 'box-sizing', 'overflow', 'overflow-x', 'overflow-y', 'overscroll-behavior',
  'width', 'min-width', 'max-width', 'inline-size', 'min-inline-size', 'max-inline-size',
  'height', 'min-height', 'max-height', 'block-size', 'min-block-size', 'max-block-size',
  'aspect-ratio',
  'margin', 'margin-block', 'margin-inline', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-block', 'padding-inline', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border', 'border-width', 'border-style', 'border-color', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-radius', 'outline', 'outline-offset',
  'background', 'background-color', 'background-image', 'background-position', 'background-size', 'background-repeat',
  'box-shadow', 'opacity', 'visibility', 'filter', 'backdrop-filter', 'clip-path', 'mix-blend-mode',
  'color', 'color-scheme', 'accent-color',
  'font', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
  'text-align', 'text-decoration', 'text-transform', 'text-overflow', 'text-wrap', 'white-space', 'word-break',
  'transform', 'translate', 'rotate', 'scale', 'transition', 'animation', 'will-change',
  'cursor', 'pointer-events', 'user-select',
];

export const CONCENTRIC_RANK: ReadonlyMap<string, number> = new Map(
  CONCENTRIC_LIST.map((prop, idx) => [prop, idx]),
);

const AT_RULE_LIST: readonly AtRuleInfo[] = [
  { name: 'media', description: 'Applies styles conditionally based on media type and feature queries.', syntax: '@media <media-query-list> { <rule-list> }', baseline: 'widely', dialect: 'css' },
  { name: 'supports', description: 'Applies styles conditionally based on browser support for CSS features.', syntax: '@supports <supports-condition> { <rule-list> }', baseline: 'widely', dialect: 'css' },
  { name: 'layer', description: 'Declares a cascade layer and controls cascade precedence order.', syntax: '@layer <layer-name>? { <rule-list> }', baseline: 'widely', dialect: 'css' },
  { name: 'container', description: 'Applies styles to elements based on the size or style of a query container.', syntax: '@container <name>? <container-condition> { <rule-list> }', baseline: 'widely', dialect: 'css' },
  { name: 'scope', description: 'Scopes style rules to a DOM subtree with optional upper and lower boundaries.', syntax: '@scope (<root>)? to (<limit>)? { <rule-list> }', baseline: 'limited', dialect: 'css' },
  { name: 'property', description: 'Registers a typed CSS custom property with syntax, inheritance, and initial value.', syntax: '@property --<name> { syntax: ...; inherits: ...; initial-value: ...; }', baseline: 'newly', dialect: 'css' },
  { name: 'starting-style', description: 'Defines starting styles for an element before its first style update for entry transitions.', syntax: '@starting-style { <rule-list> }', baseline: 'limited', dialect: 'css' },
  { name: 'keyframes', description: 'Defines intermediate steps in a CSS animation sequence.', syntax: '@keyframes <name> { from { ... } to { ... } }', baseline: 'widely', dialect: 'css' },
  { name: 'font-face', description: 'Specifies a custom font with which to display text.', syntax: '@font-face { font-family: ...; src: ...; }', baseline: 'widely', dialect: 'css' },
  { name: 'import', description: 'Imports style rules from other valid stylesheets.', syntax: '@import <url> [layer(<name>)]? [supports(<cond>)]? <media-query>?;', baseline: 'widely', dialect: 'css' },
  { name: 'charset', description: 'Specifies the character encoding used in the stylesheet.', syntax: '@charset "UTF-8";', baseline: 'widely', dialect: 'css' },
  { name: 'namespace', description: 'Defines XML namespaces to be used in a CSS stylesheet.', syntax: '@namespace <prefix>? <url>;', baseline: 'widely', dialect: 'css' },
  { name: 'page', description: 'Modifies different aspects of paged media when printing.', syntax: '@page <selector>? { <descriptors> }', baseline: 'widely', dialect: 'css' },
  { name: 'counter-style', description: 'Defines custom counter styles for lists and counters.', syntax: '@counter-style <name> { system: ...; symbols: ...; }', baseline: 'widely', dialect: 'css' },
  { name: 'position-try', description: 'Defines custom fallback positioning options for anchor-positioned elements.', syntax: '@position-try --<name> { <declarations> }', baseline: 'limited', dialect: 'css' },
  { name: 'view-transition', description: 'Opts a document into cross-document View Transitions.', syntax: '@view-transition { navigation: auto; }', baseline: 'limited', dialect: 'css' },
  { name: 'font-palette-values', description: 'Customizes the default values of a color font palette.', syntax: '@font-palette-values --<name> { ... }', baseline: 'newly', dialect: 'css' },
  // SCSS
  { name: 'use', description: 'SCSS: Loads mixins, functions, and variables from another Sass stylesheet.', syntax: "@use '<url>' [as <namespace>] [with (...)];", dialect: 'scss' },
  { name: 'forward', description: 'SCSS: Loads a Sass stylesheet and makes its members available when your stylesheet is loaded with @use.', syntax: "@forward '<url>';", dialect: 'scss' },
  { name: 'mixin', description: 'SCSS: Defines reusable styles that can be included with @include.', syntax: '@mixin <name>($args...) { ... }', dialect: 'scss' },
  { name: 'include', description: 'SCSS: Includes a mixin defined with @mixin.', syntax: '@include <name>($args...);', dialect: 'scss' },
  { name: 'function', description: 'SCSS: Defines a custom Sass function returning a value via @return.', syntax: '@function <name>($args...) { @return ...; }', dialect: 'scss' },
  { name: 'return', description: 'SCSS: Returns a value from a @function.', dialect: 'scss' },
  { name: 'extend', description: 'SCSS: Inherits styles from another selector or %placeholder.', dialect: 'scss' },
  { name: 'if', description: 'SCSS: Conditional style block.', dialect: 'scss' },
  { name: 'else', description: 'SCSS: Fallback branch for @if.', dialect: 'scss' },
  { name: 'each', description: 'SCSS: Iterates over a list or map.', dialect: 'scss' },
  { name: 'for', description: 'SCSS: Loops over a numeric range.', dialect: 'scss' },
  { name: 'while', description: 'SCSS: Loops while a condition is true.', dialect: 'scss' },
  { name: 'content', description: 'SCSS: Injects the content block passed to @include.', dialect: 'scss' },
  { name: 'debug', description: 'SCSS: Prints an expression value for debugging.', dialect: 'scss' },
  { name: 'warn', description: 'SCSS: Emits a compilation warning.', dialect: 'scss' },
  { name: 'error', description: 'SCSS: Fails compilation with an error message.', dialect: 'scss' },
  // Tailwind CSS v3/v4 & PostCSS
  { name: 'tailwind', description: 'Tailwind CSS v3: Injects base, components, or utilities styles.', dialect: 'tailwind' },
  { name: 'apply', description: 'Tailwind CSS: Inlines existing utility classes into custom CSS.', dialect: 'tailwind' },
  { name: 'theme', description: 'Tailwind CSS v4: Declares theme design tokens (--color-*, --spacing-*, --font-*).', dialect: 'tailwind' },
  { name: 'utility', description: 'Tailwind CSS v4: Defines a custom utility class.', dialect: 'tailwind' },
  { name: 'custom-variant', description: 'Tailwind CSS v4: Registers a custom variant.', dialect: 'tailwind' },
  { name: 'variant', description: 'Tailwind CSS v4: Applies a Tailwind variant inside CSS.', dialect: 'tailwind' },
  { name: 'plugin', description: 'Tailwind CSS v4: Loads a legacy JS plugin.', dialect: 'tailwind' },
  { name: 'source', description: 'Tailwind CSS v4: Explicitly specifies content source paths.', dialect: 'tailwind' },
  { name: 'reference', description: 'Tailwind CSS v4: Imports theme/utilities for @apply without emitting duplicate CSS.', dialect: 'tailwind' },
  { name: 'config', description: 'Tailwind CSS: Points to a legacy JS configuration file.', dialect: 'tailwind' },
  { name: 'custom-media', description: 'PostCSS: Declares a reusable custom media query alias.', dialect: 'postcss' },
  { name: 'custom-selector', description: 'PostCSS: Declares a reusable custom selector alias.', dialect: 'postcss' },
];

export const AT_RULES: ReadonlyMap<string, AtRuleInfo> = new Map(
  AT_RULE_LIST.map((r) => [r.name, r]),
);

const FUNCTION_LIST: readonly FunctionInfo[] = [
  { name: 'var', signature: 'var(--custom-property, fallback?)', params: [{ label: '--custom-property', doc: 'Custom property name starting with `--`.' }, { label: 'fallback?', doc: 'Optional fallback value used if the custom property is undefined.' }], description: 'Inserts the value of a CSS custom property.', baseline: 'widely' },
  { name: 'calc', signature: 'calc(expression)', params: [{ label: 'expression', doc: 'Math expression using `+`, `-`, `*`, `/` (spaces required around `+` and `-`).' }], description: 'Performs calculations when specifying CSS property values.', baseline: 'widely' },
  { name: 'min', signature: 'min(value1, value2, ...)', params: [{ label: 'value1', doc: 'First candidate value or math expression.' }, { label: 'value2', doc: 'Second candidate value or math expression.' }], description: 'Selects the smallest (most negative) value from a comma-separated list.', baseline: 'widely' },
  { name: 'max', signature: 'max(value1, value2, ...)', params: [{ label: 'value1', doc: 'First candidate value or math expression.' }, { label: 'value2', doc: 'Second candidate value or math expression.' }], description: 'Selects the largest (most positive) value from a comma-separated list.', baseline: 'widely' },
  { name: 'clamp', signature: 'clamp(minimum, preferred, maximum)', params: [{ label: 'minimum', doc: 'Lower bound value.' }, { label: 'preferred', doc: 'Ideal fluid value used when between minimum and maximum.' }, { label: 'maximum', doc: 'Upper bound value.' }], description: 'Clamps a middle value within a range between a defined minimum and maximum.', baseline: 'widely' },
  { name: 'color-mix', signature: 'color-mix(in <colorspace>, color1 [p1]?, color2 [p2]?)', params: [{ label: 'in <colorspace>', doc: 'Interpolation color space (e.g. `in oklch`, `in srgb`, `in oklab`).' }, { label: 'color1 [p1]?', doc: 'First color and optional percentage.' }, { label: 'color2 [p2]?', doc: 'Second color and optional percentage.' }], description: 'Mixes two colors in a given color space.', baseline: 'newly' },
  { name: 'light-dark', signature: 'light-dark(light-color, dark-color)', params: [{ label: 'light-color', doc: 'Color used when color-scheme is light.' }, { label: 'dark-color', doc: 'Color used when color-scheme is dark.' }], description: 'Returns one of two colors based on the active color-scheme.', baseline: 'newly' },
  { name: 'oklch', signature: 'oklch(L C H [/ alpha]?)', params: [{ label: 'L', doc: 'Perceived lightness (`0` to `1` or `0%` to `100%`).' }, { label: 'C', doc: 'Chroma (`0` to `0.4`).' }, { label: 'H', doc: 'Hue angle (`0` to `360`).' }], description: 'Expresses a perceptually uniform color in the OKLCH color space.', baseline: 'widely' },
  { name: 'oklab', signature: 'oklab(L a b [/ alpha]?)', params: [{ label: 'L', doc: 'Perceived lightness (`0` to `1` or `0%` to `100%`).' }, { label: 'a', doc: 'Green-to-red axis.' }, { label: 'b', doc: 'Blue-to-yellow axis.' }], description: 'Expresses a color in the OKLab color space.', baseline: 'widely' },
  { name: 'rgb', signature: 'rgb(R G B [/ alpha]?)', params: [{ label: 'R', doc: 'Red channel (`0`-`255` or `0%`-`100%`).' }, { label: 'G', doc: 'Green channel (`0`-`255` or `0%`-`100%`).' }, { label: 'B', doc: 'Blue channel (`0`-`255` or `0%`-`100%`).' }], description: 'Defines a color in the sRGB color space.', baseline: 'widely' },
  { name: 'hsl', signature: 'hsl(H S L [/ alpha]?)', params: [{ label: 'H', doc: 'Hue angle (`0`-`360` or `<angle>`).' }, { label: 'S', doc: 'Saturation percentage.' }, { label: 'L', doc: 'Lightness percentage.' }], description: 'Defines a color using hue, saturation, and lightness.', baseline: 'widely' },
  { name: 'linear-gradient', signature: 'linear-gradient([angle | to side]?, color-stop1, color-stop2, ...)', params: [{ label: 'direction?', doc: 'Optional angle (`90deg`) or side (`to right`).' }, { label: 'color-stop1', doc: 'Starting color stop.' }, { label: 'color-stop2', doc: 'Ending color stop.' }], description: 'Creates an image consisting of a progressive transition between two or more colors along a straight line.', baseline: 'widely' },
  { name: 'radial-gradient', signature: 'radial-gradient([shape size at position]?, color-stop1, color-stop2, ...)', params: [{ label: 'shape?', doc: 'Optional shape/size/position.' }, { label: 'color-stop1', doc: 'Center color stop.' }, { label: 'color-stop2', doc: 'Outer color stop.' }], description: 'Creates a radial gradient radiating from an origin.', baseline: 'widely' },
  { name: 'repeat', signature: 'repeat(count | auto-fill | auto-fit, track-list)', params: [{ label: 'count', doc: 'Integer count, `auto-fill`, or `auto-fit`.' }, { label: 'track-list', doc: 'Track sizing list (e.g. `1fr` or `minmax(16rem, 1fr)`).' }], description: 'Represents a repeated fragment of a CSS Grid track list.', baseline: 'widely' },
  { name: 'minmax', signature: 'minmax(min, max)', params: [{ label: 'min', doc: 'Minimum track size.' }, { label: 'max', doc: 'Maximum track size.' }], description: 'Defines a size range greater than or equal to min and less than or equal to max.', baseline: 'widely' },
  { name: 'cubic-bezier', signature: 'cubic-bezier(x1, y1, x2, y2)', params: [{ label: 'x1', doc: 'First control point X (`0`..`1`).' }, { label: 'y1', doc: 'First control point Y.' }, { label: 'x2', doc: 'Second control point X (`0`..`1`).' }, { label: 'y2', doc: 'Second control point Y.' }], description: 'Defines a cubic Bezier easing curve.', baseline: 'widely' },
  { name: 'anchor', signature: 'anchor(<anchor-name>? <anchor-side>, fallback?)', params: [{ label: 'side', doc: 'Anchor side (`top`, `bottom`, `left`, `right`, `center`, `inside`, `outside`).' }, { label: 'fallback?', doc: 'Optional fallback length.' }], description: 'Resolves to the position of an anchor element edge.', baseline: 'limited' },
  { name: 'env', signature: 'env(variable-name, fallback?)', params: [{ label: 'variable-name', doc: 'User-agent environment variable (e.g. `safe-area-inset-top`).' }, { label: 'fallback?', doc: 'Optional fallback value.' }], description: 'Inserts a user-agent-defined environment variable.', baseline: 'widely' },
  { name: 'url', signature: 'url(path)', params: [{ label: 'path', doc: 'Relative or absolute URL to a resource.' }], description: 'Includes a file or resource such as an image or font.', baseline: 'widely' },
];

export const CSS_FUNCTIONS: ReadonlyMap<string, FunctionInfo> = new Map(
  FUNCTION_LIST.map((f) => [f.name, f]),
);

export const PSEUDOS: readonly PseudoInfo[] = [
  { name: ':hover', kind: 'class', description: 'Matches when the user designates an element with a pointing device.', baseline: 'widely' },
  { name: ':focus', kind: 'class', description: 'Matches when an element has received focus.', baseline: 'widely' },
  { name: ':focus-visible', kind: 'class', description: 'Matches when an element has focus and the UA determines focus should be visibly indicated.', baseline: 'widely' },
  { name: ':focus-within', kind: 'class', description: 'Matches an element if it or any of its descendants has focus.', baseline: 'widely' },
  { name: ':active', kind: 'class', description: 'Matches when an element is being activated by the user.', baseline: 'widely' },
  { name: ':checked', kind: 'class', description: 'Matches any radio, checkbox, or option element that is checked or toggled on.', baseline: 'widely' },
  { name: ':disabled', kind: 'class', description: 'Matches any disabled element.', baseline: 'widely' },
  { name: ':enabled', kind: 'class', description: 'Matches any enabled element.', baseline: 'widely' },
  { name: ':first-child', kind: 'class', description: 'Matches the first element among a group of sibling elements.', baseline: 'widely' },
  { name: ':last-child', kind: 'class', description: 'Matches the last element among a group of sibling elements.', baseline: 'widely' },
  { name: ':nth-child()', kind: 'class', description: 'Matches elements based on their position among siblings (supports `An+B of S`).', baseline: 'widely' },
  { name: ':not()', kind: 'class', description: 'Matches elements that do not match a list of selectors.', baseline: 'widely' },
  { name: ':is()', kind: 'class', description: 'Matches any element matching any selector in the list; takes highest specificity.', baseline: 'widely' },
  { name: ':where()', kind: 'class', description: 'Matches any element matching any selector in the list with zero specificity `(0, 0, 0)`.', baseline: 'widely' },
  { name: ':has()', kind: 'class', description: 'Matches an element if any of the relative selectors passed as an argument match at least one element.', baseline: 'widely' },
  { name: ':root', kind: 'class', description: 'Matches the root element of the document (`<html>` in HTML).', baseline: 'widely' },
  { name: ':empty', kind: 'class', description: 'Matches any element that has no children.', baseline: 'widely' },
  { name: ':placeholder-shown', kind: 'class', description: 'Matches any input or textarea currently displaying placeholder text.', baseline: 'widely' },
  { name: ':user-invalid', kind: 'class', description: 'Matches an invalid form element only after the user has interacted with it.', baseline: 'newly' },
  { name: ':user-valid', kind: 'class', description: 'Matches a valid form element only after the user has interacted with it.', baseline: 'newly' },
  { name: ':popover-open', kind: 'class', description: 'Matches a popover element that is currently showing.', baseline: 'newly' },
  { name: '::before', kind: 'element', description: 'Creates a pseudo-element that is the first child of the selected element.', baseline: 'widely' },
  { name: '::after', kind: 'element', description: 'Creates a pseudo-element that is the last child of the selected element.', baseline: 'widely' },
  { name: '::placeholder', kind: 'element', description: 'Represents the placeholder text in an `<input>` or `<textarea>` element.', baseline: 'widely' },
  { name: '::selection', kind: 'element', description: 'Applies styles to the part of a document highlighted by the user.', baseline: 'widely' },
  { name: '::backdrop', kind: 'element', description: 'Box rendered immediately beneath a top-layer element such as `<dialog>` or popover.', baseline: 'widely' },
  { name: '::marker', kind: 'element', description: 'Selects the marker box of a list item.', baseline: 'widely' },
  { name: '::part()', kind: 'element', description: 'Represents any element within a shadow tree that has a matching `part` attribute.', baseline: 'widely' },
  { name: '::slotted()', kind: 'element', description: 'Represents any element placed into a slot inside an HTML template.', baseline: 'widely' },
  { name: '::view-transition-old()', kind: 'element', description: 'Static snapshot of the old view state during a View Transition.', baseline: 'newly' },
  { name: '::view-transition-new()', kind: 'element', description: 'Live representation of the new view state during a View Transition.', baseline: 'newly' },
];

export const MEDIA_FEATURES: readonly { name: string; description: string; values?: readonly string[] }[] = [
  { name: 'prefers-color-scheme', description: 'Detects whether the user requested a light or dark color theme.', values: ['dark', 'light'] },
  { name: 'prefers-reduced-motion', description: 'Detects whether the user requested minimized non-essential motion.', values: ['reduce', 'no-preference'] },
  { name: 'prefers-contrast', description: 'Detects whether the user requested more or less contrast.', values: ['more', 'less', 'custom', 'no-preference'] },
  { name: 'hover', description: 'Tests whether the primary input mechanism can hover over elements.', values: ['hover', 'none'] },
  { name: 'pointer', description: 'Tests the accuracy of the primary pointing device.', values: ['fine', 'coarse', 'none'] },
  { name: 'any-hover', description: 'Tests whether any available input mechanism can hover.', values: ['hover', 'none'] },
  { name: 'any-pointer', description: 'Tests the accuracy of any available pointing device.', values: ['fine', 'coarse', 'none'] },
  { name: 'width', description: 'Viewport width (supports range syntax e.g. `width >= 48rem`).' },
  { name: 'min-width', description: 'Minimum viewport width.' },
  { name: 'max-width', description: 'Maximum viewport width.' },
  { name: 'height', description: 'Viewport height.' },
  { name: 'inline-size', description: 'Inline dimension of a query container (`@container`).' },
  { name: 'block-size', description: 'Block dimension of a query container (`@container`).' },
  { name: 'aspect-ratio', description: 'Width-to-height aspect ratio of the viewport or container.' },
  { name: 'orientation', description: 'Orientation of the viewport or container.', values: ['portrait', 'landscape'] },
  { name: 'color-gamut', description: 'Approximate range of colors supported by the UA and display.', values: ['srgb', 'p3', 'rec2020'] },
  { name: 'dynamic-range', description: 'Brightness, contrast ratio, and color depth support.', values: ['standard', 'high'] },
  { name: 'forced-colors', description: 'Detects whether the UA enforces a limited color palette.', values: ['active', 'none'] },
  { name: 'scripting', description: 'Detects whether scripting (JavaScript) is available.', values: ['enabled', 'initial-only', 'none'] },
];

export const BASELINE_LABELS: Readonly<Record<BaselineStatus, string>> = {
  widely: 'Baseline Widely Available',
  newly: 'Baseline Newly Available',
  limited: 'Limited Availability',
};

export function mdnPropertyUrl(name: string): string {
  return `https://developer.mozilla.org/en-US/docs/Web/CSS/${encodeURIComponent(name)}`;
}

export function mdnAtRuleUrl(name: string): string {
  return `https://developer.mozilla.org/en-US/docs/Web/CSS/@${encodeURIComponent(name)}`;
}

/** Simple Levenshtein distance for "Did you mean?" typo suggestions. */
export function closestInSet(input: string, candidates: Iterable<string>, maxDist = 2): string | undefined {
  const lower = input.toLowerCase();
  if (lower.length < 3) return undefined;
  let best: string | undefined;
  let bestDist = maxDist + 1;
  for (const cand of candidates) {
    if (Math.abs(cand.length - lower.length) > maxDist) continue;
    const d = editDistance(lower, cand, bestDist - 1);
    if (d < bestDist) {
      bestDist = d;
      best = cand;
      if (d === 1) break;
    }
  }
  return best;
}

export function closestProperty(input: string, maxDist = 2): string | undefined {
  return closestInSet(input, KNOWN_PROPERTIES, maxDist);
}

function editDistance(a: string, b: string, limit: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > limit) return limit + 1;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > limit) return limit + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}
