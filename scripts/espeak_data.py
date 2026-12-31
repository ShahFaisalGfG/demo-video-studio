"""Lets espeak-ng read its data from a folder whose path holds characters outside ASCII."""
import os
import sys
from pathlib import Path

import espeakng_loader
from phonemizer.backend.espeak.wrapper import EspeakWrapper


def use_readable_data_path() -> None:
    """Work from inside the espeak-ng package when its path isn't ASCII.

    On Windows espeak-ng opens its files with the system's old code page, so a home folder such as C:\\Users\\Zoë ends the
    process. A path relative to the current folder never holds the user's name. Callers pass absolute paths for the rest."""
    data = Path(espeakng_loader.get_data_path())
    if sys.platform != "win32" or str(data).isascii():
        return
    os.chdir(data.parent)
    setattr(EspeakWrapper, "data_path", property(lambda _wrapper: data.name))
