const wireStepCodecPrimitives = String.raw`  const dec = new TextDecoder();
  const enc = new TextEncoder();
  function readVarint(buf, pos) {
    let result = 0n, shift = 0n;
    while (pos < buf.length) {
      const b = buf[pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return [result, pos];
      shift += 7n;
    }
    throw Error('Truncated protobuf varint.');
  }
  function writeVarint(val) {
    let n = typeof val === 'bigint' ? BigInt.asUintN(64, val) : BigInt(val >>> 0);
    const out = [];
    while (n >= 0x80n) { out.push(Number(n & 0x7fn) | 0x80); n >>= 7n; }
    out.push(Number(n));
    return out;
  }
  function concatBytes(chunks) {
    const total = chunks.reduce((s, c) => s + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) { out.set(c, offset); offset += c.length; }
    return out;
  }
  function encodeLenField(fieldNo, bytes) {
    return concatBytes([Uint8Array.from(writeVarint((BigInt(fieldNo) << 3n) | 2n)), Uint8Array.from(writeVarint(BigInt(bytes.length))), bytes]);
  }
  function encodeStrField(fieldNo, str) {
    return encodeLenField(fieldNo, enc.encode(str));
  }
  function parseFields(buf) {
    const fields = [];
    let pos = 0;
    while (pos < buf.length) {
      const start = pos;
      const [tag, afterTag] = readVarint(buf, pos);
      pos = afterTag;
      const no = Number(tag >> 3n), wire = Number(tag & 7n);
      if (wire === 0) {
        const [v, end] = readVarint(buf, pos); pos = end;
        fields.push({ no, wire, val: v, raw: buf.subarray(start, pos) });
      } else if (wire === 1) {
        pos += 8; fields.push({ no, wire, raw: buf.subarray(start, pos) });
      } else if (wire === 2) {
        const [lenBig, afterLen] = readVarint(buf, pos);
        const len = Number(lenBig);
        pos = afterLen + len;
        fields.push({ no, wire, bytes: buf.subarray(afterLen, pos), raw: buf.subarray(start, pos) });
      } else if (wire === 5) {
        pos += 4; fields.push({ no, wire, raw: buf.subarray(start, pos) });
      } else throw Error('Unsupported protobuf wire type: ' + wire);
    }
    return fields;
  }
  function decodeTimestamp(bytes) {
    let seconds = 0n, nanos = 0;
    for (const f of parseFields(bytes)) {
      if (f.no === 1 && f.wire === 0) seconds = f.val;
      else if (f.no === 2 && f.wire === 0) nanos = Number(f.val);
    }
    return { seconds, nanos };
  }
  function decodeOption(bytes) {
    const fields = parseFields(bytes);
    const opt = { __fields: fields };
    for (const f of fields) {
      if (f.no === 1 && f.wire === 2) opt.id = dec.decode(f.bytes);
      else if (f.no === 2 && f.wire === 2) opt.text = dec.decode(f.bytes);
    }
    return opt;
  }
  function encodeOption(opt) {
    const out = [];
    let wroteText = false;
    for (const f of opt.__fields || []) {
      if (f.no === 2 && f.wire === 2 && typeof opt.text === 'string') { out.push(encodeStrField(2, opt.text)); wroteText = true; }
      else out.push(f.raw);
    }
    if (!wroteText && typeof opt.text === 'string') out.push(encodeStrField(2, opt.text));
    return concatBytes(out);
  }
  function decodeQuestionEntry(bytes) {
    const fields = parseFields(bytes);
    const q = { options: [], __fields: fields };
    for (const f of fields) {
      if (f.no === 1 && f.wire === 2) q.question = dec.decode(f.bytes);
      else if (f.no === 2 && f.wire === 2) q.options.push(decodeOption(f.bytes));
      else if (f.no === 5 && f.wire === 2) q.writeInResponse = dec.decode(f.bytes);
    }
    return q;
  }
  function encodeQuestionEntry(q) {
    const out = [];
    let optIdx = 0;
    for (const f of q.__fields || []) {
      if (f.no === 1 && f.wire === 2 && typeof q.question === 'string') out.push(encodeStrField(1, q.question));
      else if (f.no === 2 && f.wire === 2 && optIdx < (q.options?.length || 0)) out.push(encodeLenField(2, encodeOption(q.options[optIdx++])));
      else if (f.no === 5 && f.wire === 2 && typeof q.writeInResponse === 'string') out.push(encodeStrField(5, q.writeInResponse));
      else out.push(f.raw);
    }
    return concatBytes(out);
  }
  function decodeUserItem(bytes) {
    const fields = parseFields(bytes);
    const item = { __fields: fields };
    for (const f of fields) {
      if (f.no === 1 && f.wire === 2) item.chunk = { case: 'text', value: dec.decode(f.bytes) };
      else if (f.no === 2 && f.wire === 2) item.chunk = { case: 'item', value: {} };
    }
    return item;
  }
  function encodeUserItem(item) {
    const out = [];
    for (const f of item.__fields || []) {
      if (f.no === 1 && f.wire === 2 && item.chunk?.case === 'text' && typeof item.chunk.value === 'string') out.push(encodeStrField(1, item.chunk.value));
      else out.push(f.raw);
    }
    return concatBytes(out);
  }`;

const wireStepCodecBody = String.raw`  return {
    isWireFallback: true,
    decode(input) {
      const buf = input instanceof Uint8Array ? input : new Uint8Array(input || []);
      const fields = parseFields(buf);
      const stepObj = { $typeName: 'gemini_coder.Step', status: 0, __fields: fields };
      for (const f of fields) {
        if (f.no === 4 && f.wire === 0) stepObj.status = Number(f.val);
        else if (f.no === 5 && f.wire === 2) {
          for (const mf of parseFields(f.bytes)) if (mf.no === 1 && mf.wire === 2) stepObj.metadata = { createdAt: decodeTimestamp(mf.bytes) };
        } else if (f.no === 20 && f.wire === 2) {
          const pf = parseFields(f.bytes), val = { __fields: pf };
          for (const sub of pf) {
            if (sub.no === 1 && sub.wire === 2) val.response = dec.decode(sub.bytes);
            else if (sub.no === 8 && sub.wire === 2) val.modifiedResponse = dec.decode(sub.bytes);
          }
          stepObj.step = { case: 'plannerResponse', value: val, __fieldNo: 20 };
        } else if (f.no === 94 && f.wire === 2) {
          const nf = parseFields(f.bytes), val = { __fields: nf };
          for (const sub of nf) if (sub.no === 2 && sub.wire === 2) val.notificationContent = dec.decode(sub.bytes);
          stepObj.step = { case: 'notifyUser', value: val, __fieldNo: 94 };
        } else if (f.no === 154 && f.wire === 2) {
          const qf = parseFields(f.bytes), val = { questions: [], __fields: qf };
          for (const sub of qf) if (sub.no === 1 && sub.wire === 2) val.questions.push(decodeQuestionEntry(sub.bytes));
          stepObj.step = { case: 'askQuestion', value: val, __fieldNo: 154 };
        } else if (f.no === 19 && f.wire === 2) {
          const uf = parseFields(f.bytes), val = { items: [], __fields: uf };
          for (const sub of uf) if (sub.no === 3 && sub.wire === 2) val.items.push(decodeUserItem(sub.bytes));
          stepObj.step = { case: 'userInput', value: val, __fieldNo: 19 };
        }
      }
      return stepObj;
    },
    encode(stepObj) {
      const out = [];
      const activeNo = stepObj.step?.__fieldNo;
      for (const f of stepObj.__fields || []) {
        if (f.no === activeNo && f.wire === 2) {
          const v = stepObj.step.value;
          const subOut = [];
          if (activeNo === 20) {
            for (const sf of v.__fields || []) {
              if (sf.no === 1 && sf.wire === 2 && typeof v.response === 'string') subOut.push(encodeStrField(1, v.response));
              else if (sf.no === 8 && sf.wire === 2 && typeof v.modifiedResponse === 'string') subOut.push(encodeStrField(8, v.modifiedResponse));
              else subOut.push(sf.raw);
            }
          } else if (activeNo === 94) {
            for (const sf of v.__fields || []) {
              if (sf.no === 2 && sf.wire === 2 && typeof v.notificationContent === 'string') subOut.push(encodeStrField(2, v.notificationContent));
              else subOut.push(sf.raw);
            }
          } else if (activeNo === 154) {
            let qi = 0;
            for (const sf of v.__fields || []) {
              if (sf.no === 1 && sf.wire === 2 && qi < (v.questions?.length || 0)) subOut.push(encodeLenField(1, encodeQuestionEntry(v.questions[qi++])));
              else subOut.push(sf.raw);
            }
          } else if (activeNo === 19) {
            let ii = 0;
            for (const sf of v.__fields || []) {
              if (sf.no === 3 && sf.wire === 2 && ii < (v.items?.length || 0)) subOut.push(encodeLenField(3, encodeUserItem(v.items[ii++])));
              else subOut.push(sf.raw);
            }
          }
          out.push(encodeLenField(activeNo, concatBytes(subOut)));
        } else out.push(f.raw);
      }
      return concatBytes(out);
    }
  };`;

export const wireStepCodecExpression = `(() => {\n${wireStepCodecPrimitives}\n${wireStepCodecBody}\n})()`;
