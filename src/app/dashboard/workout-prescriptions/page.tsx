'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Plus, Save, Send, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { DashboardPageHeader } from '@/components/dashboard/dashboard-page-header';

type Option = { id: string; name: string };
type CatalogExercise = { exerciseId: string; name: string; instructions: string | null };
type ExerciseDraft = {
  apymExerciseId: string;
  exerciseName: string;
  estimatedMinutesPerSet: string;
  sets: string;
  repetitions: string;
  restTime: string;
};
type Prescription = {
  id: string;
  memberId: string;
  trainerUserId: string;
  name: string;
  description: string | null;
  Member: Option;
  Trainer: Option;
  Versions: Array<{
    id: string;
    version: number;
    status: 'DRAFT' | 'PUBLISHED';
    Exercises: Array<{
      apymExerciseId: string | null;
      exerciseName: string;
      estimatedMinutesPerSet: string | number | null;
      restTime: number | null;
      position: number;
      Sets: Array<{ repetitions: number }>;
    }>;
  }>;
};

function payload<T>(body: any): T {
  if (!body?.success || body.data == null) throw new Error(body?.error ?? 'Resposta inválida da API.');
  return body.data as T;
}

const blankExercise = (): ExerciseDraft => ({ apymExerciseId: '', exerciseName: '', estimatedMinutesPerSet: '', sets: '3', repetitions: '10', restTime: '60' });

export default function WorkoutPrescriptionsPage() {
  const router = useRouter();
  const tProgress = useTranslations('memberProgress');
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [members, setMembers] = useState<Option[]>([]);
  const [trainers, setTrainers] = useState<Option[]>([]);
  const [catalog, setCatalog] = useState<CatalogExercise[]>([]);
  const [canChooseTrainer, setCanChooseTrainer] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [memberId, setMemberId] = useState('');
  const [trainerUserId, setTrainerUserId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [exercises, setExercises] = useState<ExerciseDraft[]>([blankExercise()]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [draftResponse, optionResponse, catalogResponse] = await Promise.all([
        fetch('/api/apym/workout-prescriptions', { cache: 'no-store' }),
        fetch('/api/apym/workout-prescription-options', { cache: 'no-store' }),
        fetch('/api/apym/exercises?limit=100', { cache: 'no-store' }),
      ]);
      const [draftBody, optionBody, catalogBody] = await Promise.all([draftResponse.json(), optionResponse.json(), catalogResponse.json()]);
      if (!draftResponse.ok) throw new Error(draftBody?.error ?? 'Não foi possível carregar as prescrições.');
      if (!optionResponse.ok) throw new Error(optionBody?.error ?? 'Não foi possível carregar alunos e professores.');
      const options = payload<{ members: Option[]; trainers: Option[]; canChooseTrainer: boolean }>(optionBody);
      setPrescriptions(payload<Prescription[]>(draftBody));
      setMembers(options.members);
      setTrainers(options.trainers);
      setCanChooseTrainer(options.canChooseTrainer);
      if (catalogResponse.ok) {
        setCatalog(payload<{ items: CatalogExercise[] }>(catalogBody).items);
        setMessage('');
      } else {
        setCatalog([]);
        setMessage(catalogBody?.error ?? 'Catálogo APYM indisponível. A publicação exige configuração do catálogo S2S.');
      }
      if (!options.canChooseTrainer && options.trainers.length === 1) setTrainerUserId(options.trainers[0].id);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Falha ao carregar a integração APYM.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const selectedPrescription = useMemo(() => prescriptions.find((item) => item.id === editingId) ?? null, [prescriptions, editingId]);

  function startNew() {
    setEditingId(null);
    setMemberId('');
    setTrainerUserId(canChooseTrainer ? '' : (trainers[0]?.id ?? ''));
    setName('');
    setDescription('');
    setExercises([blankExercise()]);
    setMessage('');
  }

  function edit(item: Prescription) {
    const latest = item.Versions[0];
    setEditingId(item.id);
    setMemberId(item.memberId);
    setTrainerUserId(item.trainerUserId);
    setName(item.name);
    setDescription(item.description ?? '');
    setExercises(latest?.Exercises.length ? latest.Exercises.map((exercise) => ({
      apymExerciseId: exercise.apymExerciseId ?? '',
      exerciseName: exercise.exerciseName,
      estimatedMinutesPerSet: exercise.estimatedMinutesPerSet == null ? '' : String(exercise.estimatedMinutesPerSet),
      sets: String(exercise.Sets.length),
      repetitions: String(exercise.Sets[0]?.repetitions ?? 10),
      restTime: String(exercise.restTime ?? ''),
    })) : [blankExercise()]);
    setMessage('');
  }

  function updateExercise(index: number, update: Partial<ExerciseDraft>) {
    setExercises((current) => current.map((exercise, i) => i === index ? { ...exercise, ...update } : exercise));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const body = {
        memberId,
        trainerUserId,
        name,
        description: description || null,
        exercises: exercises.map((exercise) => {
          const match = catalog.find((item) => item.exerciseId === exercise.apymExerciseId);
          const count = Number(exercise.sets);
          const repetitions = Number(exercise.repetitions);
          return {
            apymExerciseId: exercise.apymExerciseId || null,
            exerciseName: match?.name ?? exercise.exerciseName,
            estimatedMinutesPerSet: exercise.estimatedMinutesPerSet ? Number(exercise.estimatedMinutesPerSet) : null,
            restTime: exercise.restTime ? Number(exercise.restTime) : null,
            sets: Array.from({ length: Math.max(0, Math.min(50, count)) }, () => ({ repetitions })),
          };
        }),
      };
      const url = editingId ? `/api/apym/workout-prescriptions/${encodeURIComponent(editingId)}` : '/api/apym/workout-prescriptions';
      const response = await fetch(url, {
        method: editingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result?.error ?? 'Não foi possível salvar a prescrição.');
      setMessage('Rascunho salvo. O Middleware ainda exige vínculo de catálogo, estimativas e delegação válida para publicar.');
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Falha ao salvar a prescrição.');
    } finally {
      setSaving(false);
    }
  }

  async function publish(item: Prescription) {
    setSaving(true);
    try {
      const response = await fetch(`/api/apym/workout-prescriptions/${encodeURIComponent(item.id)}/publish`, { method: 'POST' });
      const result = await response.json();
      if (!response.ok) throw new Error(result?.error ?? 'Falha ao publicar no Middleware.');
      setMessage(`Prescrição publicada no APYM (versão ${result.data?.version ?? '?'}).`);
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Falha ao publicar no Middleware.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <DashboardPageHeader title="Prescrições de treino APYM" description="Crie e publique versões de treino para o aplicativo APYM." />
      {message && <div role="status" className="rounded-md border bg-card p-3 text-sm">{message}</div>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={startNew}><Plus className="mr-2 h-4 w-4" />Nova prescrição</Button>
        <Button variant="outline" onClick={() => router.push('/dashboard/workouts')}>Histórico de treinos</Button>
      </div>

      <Card>
        <CardContent className="space-y-4 pt-6">
          <h2 className="text-lg font-semibold">Prescrições</h2>
          {loading ? <p>Carregando…</p> : prescriptions.length === 0 ? <p>Nenhum rascunho ou prescrição publicada.</p> : (
            <div className="space-y-3">
              {prescriptions.map((item) => {
                const latest = item.Versions[0];
                return <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-4">
                  <div>
                    <div className="font-medium">{item.name}</div>
                    <div className="text-sm text-muted-foreground">{item.Member.name} · {item.Trainer.name} · v{latest?.version ?? 0} · {latest?.status ?? 'DRAFT'}</div>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="outline" onClick={() => edit(item)}>Editar rascunho</Button>
                    {latest?.status === 'DRAFT' && <Button disabled={saving} onClick={() => void publish(item)}><Send className="mr-2 h-4 w-4" />Publicar</Button>}
                  </div>
                </div>;
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {(editingId === null || selectedPrescription) && (
        <Card>
          <CardContent className="space-y-4 pt-6">
            <h2 className="text-lg font-semibold">{editingId ? 'Editar prescrição / criar próxima versão' : 'Nova prescrição'}</h2>
            <form className="space-y-5" onSubmit={(event) => void save(event)}>
              <div className="grid gap-4 md:grid-cols-2">
                <label className="space-y-1 text-sm">Aluno
                  <select className="w-full rounded-md border bg-background p-2" required value={memberId} onChange={(event) => setMemberId(event.target.value)}>
                    <option value="">Selecione um aluno</option>{members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
                  </select>
                </label>
                {!canChooseTrainer && memberId && (
                  <div className="flex items-end">
                    <Link
                      href={`/dashboard/trainer/members/${encodeURIComponent(memberId)}/progress`}
                      className="text-sm font-medium text-primary underline-offset-4 hover:underline"
                    >
                      {tProgress('trainerPageTitle')}
                    </Link>
                  </div>
                )}
                {canChooseTrainer && <label className="space-y-1 text-sm">Professor responsável
                  <select className="w-full rounded-md border bg-background p-2" required value={trainerUserId} onChange={(event) => setTrainerUserId(event.target.value)}>
                    <option value="">Selecione um professor</option>{trainers.map((trainer) => <option key={trainer.id} value={trainer.id}>{trainer.name}</option>)}
                  </select>
                </label>}
                <label className="space-y-1 text-sm">Nome do treino<input className="w-full rounded-md border bg-background p-2" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
                <label className="space-y-1 text-sm">Descrição<input className="w-full rounded-md border bg-background p-2" maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
              </div>
              <div className="space-y-3">
                <div className="flex items-center justify-between"><h3 className="font-medium">Exercícios prescritos</h3><Button type="button" variant="outline" onClick={() => setExercises((current) => [...current, blankExercise()])}><Plus className="mr-2 h-4 w-4" />Adicionar exercício</Button></div>
                {exercises.map((exercise, index) => <div key={index} className="grid gap-3 rounded-md border p-4 md:grid-cols-6">
                  <label className="space-y-1 text-sm md:col-span-2">Catálogo APYM
                    <select className="w-full rounded-md border bg-background p-2" value={exercise.apymExerciseId} onChange={(event) => {
                      const selected = catalog.find((item) => item.exerciseId === event.target.value);
                      updateExercise(index, { apymExerciseId: event.target.value, exerciseName: selected?.name ?? exercise.exerciseName });
                    }}><option value="">Selecione um exercício</option>{catalog.map((item) => <option key={item.exerciseId} value={item.exerciseId}>{item.name}</option>)}</select>
                  </label>
                  <label className="space-y-1 text-sm">Nome local<input className="w-full rounded-md border bg-background p-2" value={exercise.exerciseName} onChange={(event) => updateExercise(index, { exerciseName: event.target.value })} /></label>
                  <label className="space-y-1 text-sm">Séries<input className="w-full rounded-md border bg-background p-2" type="number" min={1} max={50} required value={exercise.sets} onChange={(event) => updateExercise(index, { sets: event.target.value })} /></label>
                  <label className="space-y-1 text-sm">Repetições<input className="w-full rounded-md border bg-background p-2" type="number" min={1} max={100} required value={exercise.repetitions} onChange={(event) => updateExercise(index, { repetitions: event.target.value })} /></label>
                  <label className="space-y-1 text-sm">Minutos por série<input className="w-full rounded-md border bg-background p-2" type="number" min="0.01" max="60" step="0.01" value={exercise.estimatedMinutesPerSet} onChange={(event) => updateExercise(index, { estimatedMinutesPerSet: event.target.value })} /></label>
                  <label className="space-y-1 text-sm">Descanso (segundos)<input className="w-full rounded-md border bg-background p-2" type="number" min={0} max={3600} value={exercise.restTime} onChange={(event) => updateExercise(index, { restTime: event.target.value })} /></label>
                  <div className="flex items-end md:col-span-5"><p className="text-xs text-muted-foreground">A estimativa é informada pelo professor. A publicação exige exercício APYM mapeado, estimativa e séries.</p></div>
                  <Button type="button" variant="ghost" className="text-destructive" aria-label="Remover exercício" disabled={exercises.length === 1} onClick={() => setExercises((current) => current.filter((_, i) => i !== index))}><Trash2 className="h-4 w-4" /></Button>
                </div>)}
              </div>
              <Button type="submit" disabled={saving || loading || !trainerUserId}><Save className="mr-2 h-4 w-4" />{saving ? 'Salvando…' : 'Salvar rascunho'}</Button>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
