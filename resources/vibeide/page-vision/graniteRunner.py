#!/usr/bin/env python3
"""Помощник чтения страниц моделью Granite Docling v2 через MLX.

Долгоживущий процесс: читает строки JSON из stdin, пишет строки JSON в stdout.
Модель загружается один раз по команде load и остаётся в памяти между страницами.

В stdout идут только ответы JSON: диагностика и чужой вывод библиотек — в stderr.
"""

import contextlib
import json
import os
import sys
import time
import traceback

OUT = sys.stdout
MODEL = None
PROCESSOR = None
APPLY_CHAT_TEMPLATE = None
GENERATE = None
MAX_TOKENS = 16384
DEFAULT_PROMPT = "<doclang>"


def emit(payload):
    """Одна строка JSON в настоящий stdout; библиотечный вывод сюда не попадает."""
    OUT.write(json.dumps(payload, ensure_ascii=False) + "\n")
    OUT.flush()


def error_with_id(request_id, message):
    if request_id is None:
        return {"op": "error", "error": message}
    return {"id": request_id, "error": message}


def handle_load(message):
    global MODEL, PROCESSOR, APPLY_CHAT_TEMPLATE, GENERATE
    model_dir = message.get("model_dir")
    if not isinstance(model_dir, str) or not model_dir.strip():
        return {"op": "error", "error": "Не указан каталог модели (model_dir)"}
    if not os.path.isdir(model_dir):
        return {"op": "error", "error": "Каталог модели не найден: " + model_dir}

    started = time.monotonic()
    try:
        with contextlib.redirect_stdout(sys.stderr):
            from mlx_vlm import load, generate
            from mlx_vlm.prompt_utils import apply_chat_template
    except ImportError as exc:
        return {"op": "error", "error": "Не установлен пакет mlx-vlm: " + str(exc)}
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        return {"op": "error", "error": "Не удалось подключить mlx-vlm: " + str(exc)}

    try:
        with contextlib.redirect_stdout(sys.stderr):
            model, processor = load(model_dir)
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        return {"op": "error", "error": "Не удалось загрузить модель из " + model_dir + ": " + str(exc)}

    MODEL = model
    PROCESSOR = processor
    APPLY_CHAT_TEMPLATE = apply_chat_template
    GENERATE = generate
    return {"op": "loaded", "seconds": round(time.monotonic() - started, 2)}


def handle_read(message):
    request_id = message.get("id")
    if MODEL is None or PROCESSOR is None or GENERATE is None or APPLY_CHAT_TEMPLATE is None:
        return error_with_id(request_id, "Модель ещё не загружена — сначала отправьте load")

    image = message.get("image")
    if not isinstance(image, str) or not image.strip():
        return error_with_id(request_id, "Не указан путь к картинке страницы (image)")
    if not os.path.isfile(image):
        return error_with_id(request_id, "Файл страницы не найден: " + image)

    prompt = message.get("prompt")
    if not isinstance(prompt, str) or not prompt:
        prompt = DEFAULT_PROMPT

    try:
        with contextlib.redirect_stdout(sys.stderr):
            config = getattr(MODEL, "config", None)
            chat_prompt = APPLY_CHAT_TEMPLATE(PROCESSOR, config, prompt, num_images=1)
            result = GENERATE(
                MODEL,
                PROCESSOR,
                chat_prompt,
                image=[image],
                max_tokens=MAX_TOKENS,
                temperature=0.0,
            )
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        return error_with_id(request_id, "Не удалось прочитать страницу " + image + ": " + str(exc))

    if result is None:
        text = ""
    elif isinstance(result, str):
        text = result
    else:
        # У результата есть поле text; str(result) отдал бы внутреннее представление объекта
        text = result.text if hasattr(result, "text") else str(result)
    return {"id": request_id, "doclang": text}


def main():
    global OUT
    OUT = sys.stdout
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    try:
        sys.stdin.reconfigure(encoding="utf-8")
    except Exception:
        pass

    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            message = json.loads(raw)
        except Exception as exc:
            emit({"op": "error", "error": "Строка запроса не разобрана как JSON: " + str(exc)})
            continue
        if not isinstance(message, dict):
            emit({"op": "error", "error": "Запрос должен быть объектом JSON"})
            continue

        operation = message.get("op")
        try:
            if operation == "ping":
                emit({"op": "pong"})
            elif operation == "load":
                emit(handle_load(message))
            elif operation == "read":
                emit(handle_read(message))
            else:
                emit(error_with_id(message.get("id"), "Неизвестная команда: " + str(operation)))
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            emit(error_with_id(message.get("id"), "Внутренняя ошибка помощника: " + str(exc)))


if __name__ == "__main__":
    main()
