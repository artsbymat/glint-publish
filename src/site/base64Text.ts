import { base64ToBytes, bytesToText } from "../utils/format";

export function base64ToText(value: string): string {
	return bytesToText(base64ToBytes(value));
}
