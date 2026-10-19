import torch
import torch.nn as nn
import torch.nn.functional as F_

from features import F


class HandNet(nn.Module):
    def __init__(self, emb=16, width=64, hidden=72, layers=2, dropout=0.1):
        super().__init__()
        self.cfg = {"emb": emb, "width": width, "hidden": hidden, "layers": layers, "dropout": dropout}
        self.emb = nn.Embedding(128, emb)
        self.inp = nn.Linear(F + emb, width)
        self.conv = nn.Conv1d(width, width, 5, padding=2)
        self.gru = nn.GRU(width, hidden, layers, batch_first=True, bidirectional=True, dropout=dropout if layers > 1 else 0.0)
        self.head = nn.Linear(2 * hidden, 1)

    def forward(self, pitch, feat):
        x = torch.cat([self.emb(pitch), feat], -1)
        x = F_.gelu(self.inp(x))
        x = x + F_.gelu(self.conv(x.transpose(1, 2))).transpose(1, 2)
        y, _ = self.gru(x)
        return self.head(y).squeeze(-1)


def params(m):
    return sum(p.numel() for p in m.parameters())


def from_state(state):
    m = HandNet(**state["cfg"])
    m.load_state_dict(state["model"])
    return m
