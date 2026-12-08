export function shortTriggerHash(value: string) {
  return value.length > 14 ? `${value.slice(0, 10)}...` : value;
}
