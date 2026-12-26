import {
  DeleteLinkButton,
  EditLinkButton,
  LinkToolbar,
  useComponentsContext,
  useDictionary,
  type LinkToolbarProps,
} from '@blocknote/react';

const openLinkIcon = (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    <polyline points="15 3 21 3 21 9" />
    <line x1="10" y1="14" x2="21" y2="3" />
  </svg>
);

export function createCustomLinkToolbar(onOpenLink: (url: string) => void) {
  return function CustomLinkToolbar(props: LinkToolbarProps) {
    const Components = useComponentsContext()!;
    const dict = useDictionary();

    return (
      <LinkToolbar {...props}>
        <EditLinkButton
          url={props.url}
          text={props.text}
          range={props.range}
          setToolbarOpen={props.setToolbarOpen}
          setToolbarPositionFrozen={props.setToolbarPositionFrozen}
        />
        <Components.LinkToolbar.Button
          className="bn-button"
          mainTooltip={dict.link_toolbar.open.tooltip}
          label={dict.link_toolbar.open.tooltip}
          isSelected={false}
          onClick={() => {
            props.setToolbarOpen?.(false);
            onOpenLink(props.url);
          }}
          icon={openLinkIcon}
        />
        <DeleteLinkButton
          range={props.range}
          setToolbarOpen={props.setToolbarOpen}
        />
      </LinkToolbar>
    );
  };
}
