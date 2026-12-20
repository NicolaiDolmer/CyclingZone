// #9073 · Typeprøve (køres af `tsc`, ikke af runtime): en Popover uden navn
// må ikke kunne bygges. Fjernes @ts-expect-error-linjen, fejler typecheck.
import { Button } from "react-aria-components";
import Popover from "./Popover.tsx";

const trigger = <Button>Open</Button>;

export const named = <Popover trigger={trigger} aria-label="Filters">x</Popover>;
export const labelled = <Popover trigger={trigger} aria-labelledby="title">x</Popover>;
// @ts-expect-error Popover kræver aria-label eller aria-labelledby.
export const unnamed = <Popover trigger={trigger}>x</Popover>;
