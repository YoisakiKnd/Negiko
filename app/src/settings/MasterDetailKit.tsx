import { Scroll, signal, Text, View, type JSX, type Signal } from 'nsh';
import { Input, Popover } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { Icon, type Glyph } from '../components/icons';
import { Action, BoxCheck, PillSwitch, card, row, wrap } from '../components/kit';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';

export type MasterListItem = {
  id: string;
  title: string;
  subtitle: string;
  badgeText?: string;
  badgeColor?: string;
  icon?: Glyph;
  disabled?: boolean;
  pinned?: boolean;
  kindTag?: string;
};

export type AddMenuOption = {
  id: string;
  label: string;
  subtitle?: string;
  icon?: Glyph;
  group?: string;
  onSelect: () => void;
};

export type CapabilityOption = {
  id: string;
  label: string;
  placeholder?: string;
};

export type CapabilityTestResult = {
  ok: boolean;
  summary: string;
  latencyMs?: number;
  output?: string;
};

export function FilledField(p: {
  id?: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  secret?: boolean;
  multiline?: boolean;
  submit?: () => void;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text
        style={{
          fontSize: 12,
          fontWeight: 500,
          color: colors().secondary,
          fontSmoothing: 'antialiased',
        }}
      >
        {p.label}
      </Text>
      <Input
        testID={p.id}
        value={p.value}
        placeholder={p.placeholder}
        masked={p.secret}
        multiline={p.multiline}
        autoCorrect={false}
        autoCapitalize="none"
        onChange={(e) => p.onChange(e.value)}
        onSubmit={() => p.submit?.()}
        focusStyle={{ borderColor: colors().focusRing, backgroundColor: colors().canvas }}
        style={{
          height: p.multiline ? 76 : 36,
          fontSize: 13.5,
          color: colors().ink,
          placeholderColor: colors().muted,
          paddingHorizontal: 11,
          paddingVertical: p.multiline ? 8 : 6,
          borderWidth: 1,
          borderRadius: 8,
          borderCurve: 'continuous',
          backgroundColor: colors().subtle,
          borderColor: colors().line,
          fontSmoothing: 'antialiased',
        }}
      />
    </View>
  );
}

export function ChipField(p: {
  label: string;
  options: { id: string; label: string }[];
  selected: string[];
  onToggle: (id: string) => void;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text
        style={{
          fontSize: 12,
          fontWeight: 500,
          color: colors().secondary,
          fontSmoothing: 'antialiased',
        }}
      >
        {p.label}
      </Text>
      <View style={{ ...wrap, gap: 6 }}>
        <Each of={p.options} key={(o) => o.id}>
          {(opt) => {
            const active = () => p.selected.includes(opt().id);
            return (
              <View
                role="button"
                testID={'cap-chip-' + opt().id}
                onPress={() => p.onToggle(opt().id)}
                hoverStyle={{ backgroundColor: active() ? colors().activeRow : colors().hover }}
                activeStyle={PRESS_SCALE}
                style={{
                  height: 28,
                  paddingHorizontal: 10,
                  borderRadius: 7,
                  borderCurve: 'continuous',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: active() ? colors().activeRow : colors().subtle,
                  borderWidth: 1,
                  borderColor: active() ? colors().focusRing : colors().line,
                  cursor: 'pointer',
                  transitionProperty: 'colors, opacity, transform',
                  transitionDuration: MOTION_FAST,
                  transitionTimingFunction: EASE_OUT_QUINT,
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: active() ? 600 : 400,
                    color: active() ? colors().ink : colors().secondary,
                  }}
                >
                  {opt().label}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

export function CapabilityTestCard(p: {
  idPrefix: string;
  capabilities: CapabilityOption[];
  selectedCap: Signal<string>;
  testInput: Signal<string>;
  running: Signal<boolean>;
  result: Signal<CapabilityTestResult | null>;
  onRun: () => void;
}) {
  const activeCap = () =>
    p.capabilities.find((c) => c.id === p.selectedCap()) ?? p.capabilities[0];
  return (
    <View
      testID={p.idPrefix + '-capability-test'}
      style={{
        borderTopWidth: 1,
        borderColor: colors().line,
        paddingTop: 18,
        gap: 14,
      }}
    >
      <View style={{ ...row, gap: 8 }}>
        <Text
          style={{
            flex: 1,
            fontSize: 14.5,
            fontWeight: 700,
            color: colors().ink,
            fontSmoothing: 'antialiased',
          }}
        >
          {t('p1.capabilityTest')}
        </Text>
        <If when={p.result()?.latencyMs != null}>
          <View
            style={{
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: 6,
              backgroundColor: colors().subtle,
              borderWidth: 1,
              borderColor: colors().line,
            }}
          >
            <Text
              style={{
                fontFamily: 'monospace',
                fontSize: 11,
                fontWeight: 600,
                color: colors().jade,
              }}
            >
              {`${p.result()!.latencyMs}ms`}
            </Text>
          </View>
        </If>
      </View>

      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 12, color: colors().secondary }}>{t('p1.testCapability')}</Text>
        <View style={{ ...wrap, gap: 6 }}>
          <Each of={p.capabilities} key={(c) => c.id}>
            {(cap) => {
              const active = () => cap().id === activeCap()?.id;
              return (
                <View
                  role="button"
                  testID={`${p.idPrefix}-test-cap-${cap().id}`}
                  onPress={() => p.selectedCap.set(cap().id)}
                  hoverStyle={{ backgroundColor: active() ? colors().activeRow : colors().hover }}
                  activeStyle={PRESS_SCALE}
                  style={{
                    height: 28,
                    paddingHorizontal: 11,
                    borderRadius: 7,
                    borderCurve: 'continuous',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: active() ? colors().activeRow : colors().subtle,
                    borderWidth: 1,
                    borderColor: active() ? colors().focusRing : colors().line,
                    cursor: 'pointer',
                    transitionProperty: 'colors, opacity, transform',
                    transitionDuration: MOTION_FAST,
                    transitionTimingFunction: EASE_OUT_QUINT,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: active() ? 600 : 400,
                      color: active() ? colors().ink : colors().secondary,
                    }}
                  >
                    {cap().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      <FilledField
        id={p.idPrefix + '-test-input'}
        label={t('p1.testInput')}
        value={p.testInput()}
        placeholder={activeCap()?.placeholder ?? 'Hello'}
        onChange={(v) => p.testInput.set(v)}
        submit={p.onRun}
      />

      <View style={{ ...row, gap: 10 }}>
        <Action
          primary
          pill
          icon="play"
          id={p.idPrefix + '-run-test'}
          text={p.running() ? t('p1.testing') : t('p1.startTest')}
          disabled={p.running()}
          on={p.onRun}
        />
        <If when={p.result()}>
          {(res) => (
            <View style={{ ...row, flex: 1, gap: 6 }}>
              <Icon
                name={res().ok ? 'check' : 'close'}
                size={13}
                color={res().ok ? colors().jade : colors().danger}
              />
              <Text
                style={{
                  flex: 1,
                  fontSize: 12,
                  fontWeight: 600,
                  color: res().ok ? colors().jade : colors().danger,
                  numberOfLines: 1,
                }}
              >
                {res().summary}
              </Text>
            </View>
          )}
        </If>
      </View>

      <If when={p.result()?.output}>
        <View
          selectable
          testID={p.idPrefix + '-test-output'}
          style={{
            padding: 11,
            borderRadius: 9,
            backgroundColor: colors().codeBg,
            borderWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Text
            style={{
              fontFamily: 'monospace',
              fontSize: 11.5,
              lineHeight: 17.5,
              color: colors().ink,
            }}
          >
            {p.result()!.output!}
          </Text>
        </View>
      </If>
    </View>
  );
}

export function MasterDetailLayout(p: {
  idPrefix: string;
  items: MasterListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  addOptions: AddMenuOption[];
  filterOptions?: { id: string; label: string }[];
  activeFilter?: Signal<string>;
  sortMode?: Signal<'pinned' | 'name'>;
  onBatchAction?: (action: 'enable' | 'disable' | 'delete', ids: string[]) => void;
  detailHeader?: {
    title: string;
    subtitle: string;
    disabled?: boolean;
    pinned?: boolean;
    onToggleDisabled?: (next: boolean) => void;
    onTogglePinned?: (next: boolean) => void;
  };
  detailBody: JSX.Element;
  detailFooter?: {
    saveId?: string;
    saveLabel?: string;
    onSave?: () => void;
    moreOpen?: Signal<boolean>;
    hasMore?: boolean;
    onClone?: () => void;
    onExportJson?: () => void;
    onDelete?: () => void;
  };
  capabilityCard?: JSX.Element;
}) {
  const addOpen = signal(false);
  const sortOpen = signal(false);
  const actionsOpen = signal(false);
  const batchMode = signal(false);
  const batchSelected = signal<string[]>([]);

  const toggleBatchId = (id: string) => {
    batchSelected.update((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const runBatch = (action: 'enable' | 'disable' | 'delete') => {
    const ids = batchSelected();
    if (!ids.length) return;
    p.onBatchAction?.(action, ids);
    batchSelected.set([]);
    batchMode.set(false);
  };

  const renderAddPopover = () => (
    <Popover
      open={addOpen()}
      onOpenChange={(e) => addOpen.set(e.open)}
      placement="bottom"
      popupStyle={{
        ...card,
        width: 272,
        maxHeight: 380,
        padding: 6,
        gap: 3,
        borderColor: colors().lineStrong,
        boxShadow: colors().shadowMd,
      }}
      trigger={
        <View
          role="button"
          testID={p.idPrefix + '-add-btn'}
          accessibilityLabel={t('p1.add')}
          hoverStyle={{ backgroundColor: colors().hover }}
          activeStyle={PRESS_SCALE}
          style={{
            ...row,
            height: 28,
            paddingHorizontal: 10,
            borderRadius: 7,
            borderCurve: 'continuous',
            backgroundColor: colors().activeRow,
            cursor: 'pointer',
            gap: 4,
            transitionProperty: 'colors, opacity, transform',
            transitionDuration: MOTION_FAST,
            transitionTimingFunction: EASE_OUT_QUINT,
          }}
        >
          <Icon name="plus" size={12.5} color={colors().ink} />
          <Text
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: colors().ink,
              fontSmoothing: 'antialiased',
            }}
          >
            {t('p1.add')}
          </Text>
        </View>
      }
    >
      <Scroll style={{ maxHeight: 350 }} contentStyle={{ gap: 2 }}>
        <Each of={p.addOptions} key={(opt) => opt.id}>
          {(opt) => (
            <View
              role="button"
              testID={p.idPrefix + '-add-' + opt().id}
              onPress={() => {
                addOpen.set(false);
                opt().onSelect();
              }}
              hoverStyle={{ backgroundColor: colors().hover }}
              style={{
                ...row,
                paddingHorizontal: 9,
                paddingVertical: 7,
                borderRadius: 7,
                gap: 8,
                cursor: 'pointer',
              }}
            >
              <If when={opt().icon}>
                {(ic) => <Icon name={ic()} size={13.5} color={colors().jade} />}
              </If>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: colors().ink,
                    numberOfLines: 1,
                  }}
                >
                  {opt().label}
                </Text>
                <If when={opt().subtitle}>
                  <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
                    {opt().subtitle!}
                  </Text>
                </If>
              </View>
            </View>
          )}
        </Each>
      </Scroll>
    </Popover>
  );

  const hasItems = () => p.items.length > 0;

  return (
    <View
      testID={p.idPrefix + '-master-detail'}
      style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}
    >
      {/* Left Master Column — automatically hidden when items.length === 0 to prevent an empty black void */}
      <If when={hasItems()}>
        <View
          style={{
            width: 248,
            minHeight: 0,
            borderRightWidth: 1,
            borderColor: colors().line,
            paddingHorizontal: 12,
            paddingTop: 14,
            gap: 10,
          }}
        >
          {/* Compact Top Toolbar: [+ Add] on left, quiet Sort/Filter & Batch icon triggers on right */}
          <View style={{ ...row, gap: 4 }}>
            {renderAddPopover()}
            <View style={{ flex: 1 }} />
            <Popover
              open={sortOpen()}
              onOpenChange={(e) => sortOpen.set(e.open)}
              placement="bottom"
              popupStyle={{
                ...card,
                width: 210,
                padding: 6,
                gap: 4,
                borderColor: colors().lineStrong,
                boxShadow: colors().shadowMd,
              }}
              trigger={
                <View
                  role="button"
                  testID={p.idPrefix + '-sort-btn'}
                  accessibilityLabel={t('p1.sortFilter')}
                  hoverStyle={{ backgroundColor: colors().hover }}
                  activeStyle={PRESS_SCALE}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 7,
                    borderCurve: 'continuous',
                    backgroundColor: sortOpen() ? colors().activeRow : 'transparent',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    transitionProperty: 'colors, opacity, transform',
                    transitionDuration: MOTION_FAST,
                    transitionTimingFunction: EASE_OUT_QUINT,
                  }}
                >
                  <Icon name="sliders" size={13.5} color={colors().secondary} />
                </View>
              }
            >
              <View style={{ gap: 4 }}>
                <If when={p.sortMode}>
                  <Action
                    size="xs"
                    active={p.sortMode!() === 'pinned'}
                    text={t('p1.sortPinned')}
                    on={() => {
                      p.sortMode!.set('pinned');
                      sortOpen.set(false);
                    }}
                  />
                  <Action
                    size="xs"
                    active={p.sortMode!() === 'name'}
                    text={t('p1.sortName')}
                    on={() => {
                      p.sortMode!.set('name');
                      sortOpen.set(false);
                    }}
                  />
                </If>
                <If when={p.filterOptions && p.activeFilter}>
                  <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
                  <Each of={p.filterOptions!} key={(f) => f.id}>
                    {(f) => (
                      <Action
                        size="xs"
                        id={p.idPrefix + '-filter-' + f().id}
                        active={p.activeFilter!() === f().id}
                        text={f().label}
                        on={() => {
                          p.activeFilter!.set(f().id);
                          sortOpen.set(false);
                        }}
                      />
                    )}
                  </Each>
                </If>
              </View>
            </Popover>

            <View
              role="button"
              testID={p.idPrefix + '-batch-btn'}
              accessibilityLabel={batchMode() ? t('p1.batchDone') : t('p1.batch')}
              onPress={() => {
                batchMode.set(!batchMode());
                batchSelected.set([]);
              }}
              hoverStyle={{ backgroundColor: colors().hover }}
              activeStyle={PRESS_SCALE}
              style={{
                height: 28,
                minWidth: 28,
                paddingHorizontal: batchMode() ? 8 : 0,
                borderRadius: 7,
                borderCurve: 'continuous',
                backgroundColor: batchMode() ? colors().activeRow : 'transparent',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                transitionProperty: 'colors, opacity, transform',
                transitionDuration: MOTION_FAST,
                transitionTimingFunction: EASE_OUT_QUINT,
              }}
            >
              <If
                when={batchMode()}
                else={<Icon name="check" size={13.5} color={colors().secondary} />}
              >
                <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().ink }}>
                  {t('p1.batchDone')}
                </Text>
              </If>
            </View>
          </View>

          <If when={batchMode() && batchSelected().length > 0 && p.onBatchAction}>
            <View style={{ ...wrap, gap: 4 }}>
              <Action size="xs" variant="subtle" text={t('p1.batchEnable')} on={() => runBatch('enable')} />
              <Action size="xs" variant="subtle" text={t('p1.batchDisable')} on={() => runBatch('disable')} />
              <Action size="xs" danger text={t('p1.batchDelete')} on={() => runBatch('delete')} />
            </View>
          </If>

          {/* Soft frameless hover rows */}
          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 3, paddingBottom: 16 }}>
            <Each of={p.items} key={(it) => it.id}>
              {(item) => {
                const active = () => item().id === p.selectedId;
                return (
                  <View
                    role="button"
                    testID={p.idPrefix + '-card-' + item().id.replace(/:/g, '-')}
                    accessibilityLabel={item().title}
                    onPress={() => {
                      if (batchMode()) toggleBatchId(item().id);
                      else p.onSelect(item().id);
                    }}
                    hoverStyle={{
                      backgroundColor: active() ? colors().activeRow : colors().hover,
                    }}
                    style={{
                      ...row,
                      gap: 9,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 8,
                      borderCurve: 'continuous',
                      backgroundColor: active() ? colors().activeRow : 'transparent',
                      opacity: item().disabled ? 0.52 : 1,
                      cursor: 'pointer',
                      transitionProperty: 'colors, opacity',
                      transitionDuration: MOTION_FAST,
                      transitionTimingFunction: EASE_OUT_QUINT,
                    }}
                  >
                    <If when={batchMode()}>
                      <BoxCheck
                        testID={p.idPrefix + '-batch-check-' + item().id}
                        checked={batchSelected().includes(item().id)}
                        accessibilityLabel={item().title}
                        onChange={() => toggleBatchId(item().id)}
                      />
                    </If>
                    <View
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 7,
                        borderCurve: 'continuous',
                        backgroundColor: colors().subtle,
                        borderWidth: 1,
                        borderColor: colors().line,
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <If
                        when={item().icon}
                        else={
                          <Text
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              color: item().badgeColor ?? colors().secondary,
                              fontFamily: 'monospace',
                            }}
                          >
                            {item().badgeText ?? '{}'}
                          </Text>
                        }
                      >
                        {(ic) => <Icon name={ic()} size={13.5} color={item().badgeColor ?? colors().secondary} />}
                      </If>
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <View style={{ ...row, gap: 4 }}>
                        <Text
                          style={{
                            flex: 1,
                            fontSize: 13,
                            fontWeight: active() ? 600 : 500,
                            color: colors().ink,
                            numberOfLines: 1,
                            fontSmoothing: 'antialiased',
                          }}
                        >
                          {item().title}
                        </Text>
                        <If when={item().pinned}>
                          <Icon name="star" size={11} color={colors().amber} />
                        </If>
                      </View>
                      <Text
                        style={{
                          fontSize: 11,
                          color: colors().muted,
                          numberOfLines: 1,
                        }}
                      >
                        {item().subtitle}
                      </Text>
                    </View>
                  </View>
                );
              }}
            </Each>
          </Scroll>
        </View>
      </If>

      {/* Detail Form Stage — expands cleanly to spacious 720px form when list is empty */}
      <Scroll
        style={{ flex: 1, minWidth: 0, minHeight: 0 }}
        contentStyle={{
          paddingHorizontal: hasItems() ? 32 : 36,
          paddingTop: 18,
          paddingBottom: 36,
        }}
      >
        <View
          testID={p.idPrefix + '-detail-card'}
          style={{ width: '100%', maxWidth: 720, gap: 18 }}
        >
          <If when={p.detailHeader}>
            {(hdr) => (
              <View style={{ ...row, gap: 12, paddingBottom: 4 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <Text
                    style={{
                      fontSize: 16,
                      fontWeight: 700,
                      color: colors().ink,
                      numberOfLines: 1,
                      fontSmoothing: 'antialiased',
                    }}
                  >
                    {hdr().title}
                  </Text>
                  <Text style={{ fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
                    {hdr().subtitle}
                  </Text>
                </View>
                <If when={!hasItems()}>{renderAddPopover()}</If>
                <If when={hdr().onToggleDisabled}>
                  <View style={{ ...row, gap: 6 }}>
                    <PillSwitch
                      id={p.idPrefix + '-disabled-switch'}
                      label={t('p1.disabled')}
                      color={colors().amber}
                      checked={!!hdr().disabled}
                      set={(next) => hdr().onToggleDisabled?.(next)}
                    />
                    <Text style={{ fontSize: 12, color: colors().secondary }}>{t('p1.disabled')}</Text>
                  </View>
                </If>
                <If when={hdr().onTogglePinned}>
                  <View style={{ ...row, gap: 6 }}>
                    <PillSwitch
                      id={p.idPrefix + '-pinned-switch'}
                      label={t('p1.pinned')}
                      checked={!!hdr().pinned}
                      set={(next) => hdr().onTogglePinned?.(next)}
                    />
                    <Text style={{ fontSize: 12, color: colors().secondary }}>{t('p1.pinned')}</Text>
                  </View>
                </If>
              </View>
            )}
          </If>

          {p.detailBody}

          <If when={p.detailFooter}>
            {(foot) => (
              <View style={{ ...row, paddingTop: 6, gap: 10 }}>
                <If when={foot().onSave}>
                  <Action
                    primary
                    pill
                    id={foot().saveId ?? p.idPrefix + '-save'}
                    text={foot().saveLabel ?? t('common.save')}
                    on={() => foot().onSave?.()}
                  />
                </If>
                <View style={{ flex: 1 }} />
                <If when={foot().hasMore && foot().moreOpen}>
                  <Action
                    size="xs"
                    variant="ghost"
                    icon={foot().moreOpen!() ? 'chevronDown' : 'chevronRight'}
                    id={p.idPrefix + '-more-btn'}
                    text={t('p1.more')}
                    on={() => foot().moreOpen!.set(!foot().moreOpen!())}
                  />
                </If>
                <If when={foot().onClone || foot().onExportJson || foot().onDelete}>
                  <Popover
                    open={actionsOpen()}
                    onOpenChange={(e) => actionsOpen.set(e.open)}
                    placement="top"
                    popupStyle={{
                      ...card,
                      width: 170,
                      padding: 6,
                      gap: 3,
                      borderColor: colors().lineStrong,
                      boxShadow: colors().shadowMd,
                    }}
                    trigger={
                      <View
                        role="button"
                        testID={p.idPrefix + '-item-actions'}
                        hoverStyle={{ backgroundColor: colors().hover }}
                        activeStyle={PRESS_SCALE}
                        style={{
                          height: 30,
                          paddingHorizontal: 12,
                          borderRadius: 7,
                          backgroundColor: colors().subtle,
                          borderWidth: 1,
                          borderColor: colors().line,
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: 500, color: colors().ink }}>
                          {t('p1.itemActions')}
                        </Text>
                      </View>
                    }
                  >
                    <If when={foot().onClone}>
                      <Action
                        size="xs"
                        icon="copy"
                        text={t('p1.clone')}
                        on={() => {
                          actionsOpen.set(false);
                          foot().onClone?.();
                        }}
                      />
                    </If>
                    <If when={foot().onExportJson}>
                      <Action
                        size="xs"
                        icon="download"
                        text={t('p1.exportJson')}
                        on={() => {
                          actionsOpen.set(false);
                          foot().onExportJson?.();
                        }}
                      />
                    </If>
                    <If when={foot().onDelete}>
                      <Action
                        size="xs"
                        danger
                        icon="trash"
                        id={p.idPrefix + '-delete-item'}
                        text={t('common.delete')}
                        on={() => {
                          actionsOpen.set(false);
                          foot().onDelete?.();
                        }}
                      />
                    </If>
                  </Popover>
                </If>
              </View>
            )}
          </If>

          {p.capabilityCard}
        </View>
      </Scroll>
    </View>
  );
}
